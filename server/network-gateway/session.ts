import type { IncomingHttpHeaders } from "node:http";

import { detectChallenge, isRealPage } from "./challenge.ts";
import type { SourceFetch } from "./curl-transport.ts";
import { GatewayError } from "./errors.ts";
import type { Solver } from "./solver.ts";
import { imageUrl, type SourceDefinition, type SourceRequest, sourceUrl } from "./sources.ts";

export const MAX_SOURCE_BODY_BYTES = 4 * 1024 * 1024;
/** Images of the image route (a comic page is usually 0.3–3 MB). */
export const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"]);
const MAX_REDIRECTS = 3;
const MAX_COOKIES = 64;
const PER_SOURCE_CONCURRENCY = 4;
const PER_SOURCE_QUEUE = 32;
const FALLBACK_USER_AGENT = "TascabileNetworkGateway/1";
const NAVIGATION_HEADERS = /^(?:sec-fetch-[\w-]+|origin)$/u;

export type SessionLogger = (event: Record<string, string | number>) => void;

/** Counting semaphore with a bounded queue; a full queue is BUSY, never an unbounded wait. */
export class Semaphore {
  private active = 0;
  private readonly queue: (() => void)[] = [];
  private readonly limit: number;
  private readonly queueLimit: number;

  constructor(limit: number, queueLimit: number) {
    this.limit = limit;
    this.queueLimit = queueLimit;
  }

  get size(): number {
    return this.active;
  }

  async acquire(signal: AbortSignal): Promise<() => void> {
    if (this.active < this.limit) {
      this.active++;
      return this.releaser();
    }
    if (this.queue.length >= this.queueLimit) throw new GatewayError("BUSY", false, 1);
    await new Promise<void>((resolve, reject) => {
      const entry = () => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      };
      const onAbort = () => {
        const index = this.queue.indexOf(entry);
        if (index >= 0) this.queue.splice(index, 1);
        reject(new GatewayError("BUSY", false, 1));
      };
      if (signal.aborted) return onAbort();
      this.queue.push(entry);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    // The releasing holder handed its slot over: `active` is unchanged.
    return this.releaser();
  }

  private releaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.queue.shift();
      if (next) next();
      else this.active--;
    };
  }
}

export interface SessionOptions {
  /** HTTPS exchange with the source (curl in production). */
  transport: SourceFetch;
  solver?: Solver;
  /** Shared by every source: one Chromium renewal at a time. */
  renewalGate: Semaphore;
  fetchTimeoutMs: number;
  renewTimeoutMs?: number;
  cooldownMs?: number;
  now?: () => number;
  signal?: AbortSignal;
  logger?: SessionLogger;
}

export interface ImageReply {
  contentType: string;
  body: Buffer;
}

export interface SourceReply {
  status: number;
  url: string;
  headers: { "content-type": string };
  body: string;
}

interface StoredCookie {
  value: string;
  /** Milliseconds since the epoch. */
  expires?: number;
}

type Exchange<T> = { value: T } | { challenge: true };

const COOKIE_NAME = /^[!#$%&'*+\-.^\w`|~]{1,256}$/u;
const COOKIE_VALUE = /^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]{0,4096}$/u;

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

function textual(type: string): boolean {
  return (
    type === "" ||
    type.startsWith("text/") ||
    /^application\/(?:json|xml|xhtml\+xml|javascript|[\w.-]+\+(?:json|xml))$/u.test(type)
  );
}

function decode(body: Buffer, contentType: string): string {
  const charset = /;\s*charset="?([\w-]+)"?/iu.exec(contentType)?.[1]?.toLowerCase() ?? "utf-8";
  try {
    return new TextDecoder(charset).decode(body);
  } catch {
    return new TextDecoder("utf-8").decode(body);
  }
}

export class SourceSession {
  private readonly cookies = new Map<string, StoredCookie>();
  private userAgent?: string;
  private obtainedAt?: number;
  private jarGeneration = 0;
  private renewal?: Promise<void>;
  private cooldownUntil = 0;
  /** Requests being served, including those waiting for a renewal or a slot. */
  private pending = 0;
  private readonly slots = new Semaphore(PER_SOURCE_CONCURRENCY, PER_SOURCE_QUEUE);
  private readonly counters = {
    requests: 0,
    images: 0,
    challenges: 0,
    renewalsOk: 0,
    renewalsFailed: 0,
    renewalMsTotal: 0,
  };
  private readonly now: () => number;
  readonly source: SourceDefinition;
  private readonly options: SessionOptions;

  constructor(source: SourceDefinition, options: SessionOptions) {
    this.source = source;
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  get solverConfigured(): boolean {
    return this.options.solver !== undefined;
  }

  metrics(): Record<string, number | null> {
    const { renewalMsTotal, ...counters } = this.counters;
    return {
      ...counters,
      renewalAvgMs: counters.renewalsOk ? Math.round(renewalMsTotal / counters.renewalsOk) : null,
      cookieAgeSeconds:
        this.obtainedAt === undefined ? null : Math.floor((this.now() - this.obtainedAt) / 1_000),
      inFlight: this.slots.size,
    };
  }

  /** Drops cookies and User-Agent: the next request renews the session. */
  reset(): void {
    this.cookies.clear();
    this.userAgent = undefined;
    this.obtainedAt = undefined;
    this.jarGeneration++;
  }

  fetch(request: SourceRequest): Promise<SourceReply> {
    this.counters.requests++;
    return this.run(() => this.exchange(request));
  }

  /**
   * Downloads an image of the source with the session's cookies and User-Agent, over the
   * same transport as the pages. Same renewal rules as `fetch`: one retry after a renewal.
   */
  image(url: URL): Promise<ImageReply> {
    this.counters.images++;
    return this.run(() => this.imageExchange(url));
  }

  /**
   * One exchange, repeated once after a challenge. A renewal takes far longer than an
   * exchange, so nobody holds a slot, or waits for one, while it runs.
   */
  private async run<T>(exchange: () => Promise<Exchange<T>>): Promise<T> {
    if (this.pending >= PER_SOURCE_CONCURRENCY + PER_SOURCE_QUEUE) {
      throw new GatewayError("BUSY", false, 1);
    }
    this.pending++;
    let release: (() => void) | undefined;
    try {
      let renewed = await this.ready();
      release = await this.slot();
      // Queued while another request found the session expired: start with its cookies.
      if (!renewed && this.renewal) {
        release();
        renewed = await this.ready();
        release = await this.slot();
      }
      let generation = this.jarGeneration;
      const result = await exchange();
      if ("value" in result) return result.value;
      this.counters.challenges++;
      if (!this.options.solver) throw new GatewayError("HUMAN_VERIFICATION_REQUIRED");
      // Another request may have renewed meanwhile: then only retry with its cookies.
      if (!renewed && generation === this.jarGeneration) {
        release();
        await this.renew();
        release = await this.slot();
      }
      generation = this.jarGeneration;
      const retry = await exchange();
      if ("value" in retry) return retry.value;
      this.counters.challenges++;
      // The newest cookies are refused too: another renewal now would change nothing.
      if (generation === this.jarGeneration) this.coolDown();
      throw new GatewayError("HUMAN_VERIFICATION_REQUIRED");
    } finally {
      release?.();
      this.pending--;
    }
  }

  private slot(): Promise<() => void> {
    return this.slots.acquire(this.signal(this.options.fetchTimeoutMs));
  }

  /** Waits for the renewal of a cold session, or one in progress; true with new cookies. */
  private async ready(): Promise<boolean> {
    if (!this.options.solver) return false;
    if (this.userAgent === undefined) {
      await this.renew();
      return true;
    }
    // After a failed renewal the current cookies may still do for this request.
    return (
      this.renewal?.then(
        () => true,
        () => false,
      ) ?? false
    );
  }

  private coolDown(): void {
    this.cooldownUntil = this.now() + (this.options.cooldownMs ?? 60_000);
  }

  private imageHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
      "accept-language": this.source.headers["accept-language"] ?? "en-US,en;q=0.5",
      referer: this.source.headers.referer ?? this.source.warmUpUrl,
      "sec-fetch-dest": "image",
      "sec-fetch-mode": "no-cors",
      "sec-fetch-site": "same-site",
      "user-agent": this.userAgent ?? FALLBACK_USER_AGENT,
    };
    const now = this.now();
    const jar = [...this.cookies]
      .filter(([, cookie]) => cookie.expires === undefined || cookie.expires > now)
      .map(([name, cookie]) => `${name}=${cookie.value}`)
      .join("; ");
    if (jar) headers.cookie = jar;
    return headers;
  }

  private async imageExchange(start: URL): Promise<Exchange<ImageReply>> {
    const signal = this.signal(this.options.fetchTimeoutMs);
    const deadline = Date.now() + this.options.fetchTimeoutMs;
    let url = start;
    let navigation = true;
    for (let hop = 0; ; hop++) {
      const send = () => {
        const headers = this.imageHeaders();
        if (!navigation) {
          for (const name of Object.keys(headers)) {
            if (NAVIGATION_HEADERS.test(name)) delete headers[name];
          }
        }
        return this.options.transport(url, {
          method: "GET",
          headers,
          body: null,
          maxBytes: MAX_IMAGE_BYTES,
          signal,
          timeoutMs: Math.max(1_000, deadline - Date.now()),
        });
      };
      let response = await send();
      if (navigation && !response.httpVersion.startsWith("2") && this.challenged(response, url)) {
        navigation = false;
        response = await send();
      }
      this.storeCookies(response.headers);
      if (response.status >= 300 && response.status < 400) {
        const location = first(response.headers.location);
        let target: URL;
        try {
          target = new URL(location, url);
        } catch {
          throw new GatewayError("UPSTREAM_REDIRECT");
        }
        if (detectChallenge(this.source, { status: 200, headers: {}, body: "" }, target)) {
          return { challenge: true };
        }
        const next = location ? imageUrl(this.source, target.href) : undefined;
        if (!next || hop >= MAX_REDIRECTS) throw new GatewayError("UPSTREAM_REDIRECT");
        url = next;
        continue;
      }
      if (this.challenged(response, url)) return { challenge: true };
      if (response.status === 404) throw new GatewayError("NOT_FOUND");
      const contentType = first(response.headers["content-type"])
        .split(";", 1)[0]!
        .trim()
        .toLowerCase();
      if (response.status !== 200 || !IMAGE_TYPES.has(contentType) || response.body.length === 0) {
        throw new GatewayError("UPSTREAM_INVALID");
      }
      return { value: { contentType, body: response.body } };
    }
  }

  private signal(timeoutMs: number): AbortSignal {
    return AbortSignal.any([
      AbortSignal.timeout(timeoutMs),
      ...(this.options.signal ? [this.options.signal] : []),
    ]);
  }

  /** Single-flight per source, one renewal at a time across sources, none during the cooldown. */
  private renew(): Promise<void> {
    if (this.renewal) return this.renewal;
    const remaining = Math.ceil((this.cooldownUntil - this.now()) / 1_000);
    if (remaining > 0) return Promise.reject(new GatewayError("SOLVER_COOLDOWN", false, remaining));
    const solver = this.options.solver;
    if (!solver) return Promise.reject(new GatewayError("HUMAN_VERIFICATION_REQUIRED"));
    this.renewal = (async () => {
      const signal = this.signal(this.options.renewTimeoutMs ?? 75_000);
      const start = this.now();
      let release: (() => void) | undefined;
      try {
        release = await this.options.renewalGate.acquire(signal);
        const solution = await solver(this.source.warmUpUrl, this.source.waitInSeconds, signal);
        const page = {
          status: solution.status,
          headers: { "content-type": "text/html" },
          body: solution.response,
        };
        if (!sourceUrl(this.source, solution.url) || !isRealPage(this.source, page)) {
          throw new GatewayError("HUMAN_VERIFICATION_REQUIRED");
        }
        this.cookies.clear();
        for (const cookie of solution.cookies) {
          const domain = cookie.domain.replace(/^\./u, "");
          if (!this.source.hosts.some((host) => host === domain || host.endsWith(`.${domain}`))) {
            continue;
          }
          if (this.cookies.size >= MAX_COOKIES) break;
          this.cookies.set(cookie.name, {
            value: cookie.value,
            expires: cookie.expires === undefined ? undefined : cookie.expires * 1_000,
          });
        }
        this.userAgent = solution.userAgent;
        this.obtainedAt = this.now();
        this.jarGeneration++;
        const elapsed = this.now() - start;
        this.counters.renewalsOk++;
        this.counters.renewalMsTotal += elapsed;
        this.options.logger?.({
          event: "session_renewal",
          source: this.source.id,
          result: "OK",
          elapsedMs: elapsed,
          cookies: this.cookies.size,
        });
      } catch (error) {
        const failure =
          error instanceof GatewayError && !signal.aborted
            ? error
            : new GatewayError("SOLVER_UNAVAILABLE");
        this.counters.renewalsFailed++;
        this.coolDown();
        this.options.logger?.({
          event: "session_renewal",
          source: this.source.id,
          result: failure.code,
          elapsedMs: this.now() - start,
        });
        throw failure;
      } finally {
        release?.();
      }
    })().finally(() => {
      this.renewal = undefined;
    });
    return this.renewal;
  }

  private headersFor(request: SourceRequest, method: string): Record<string, string> {
    const headers: Record<string, string> = {
      ...this.source.headers,
      ...request.headers,
      "user-agent": this.userAgent ?? FALLBACK_USER_AGENT,
    };
    if (method === "GET") {
      delete headers["content-type"];
      // Chrome sends Origin on POST, not on a GET navigation.
      delete headers.origin;
    }
    const now = this.now();
    const jar = [...this.cookies]
      .filter(([, cookie]) => cookie.expires === undefined || cookie.expires > now)
      .map(([name, cookie]) => `${name}=${cookie.value}`)
      .join("; ");
    if (jar) headers.cookie = jar;
    return headers;
  }

  private storeCookies(headers: IncomingHttpHeaders): void {
    for (const line of headers["set-cookie"] ?? []) {
      const [pair = "", ...attributes] = line.split(";");
      const separator = pair.indexOf("=");
      if (separator <= 0) continue;
      const name = pair.slice(0, separator).trim();
      const value = pair.slice(separator + 1).trim();
      if (!COOKIE_NAME.test(name) || !COOKIE_VALUE.test(value)) continue;
      let expires: number | undefined;
      for (const attribute of attributes) {
        const [key = "", raw = ""] = attribute.split("=", 2).map((part) => part.trim());
        if (key.toLowerCase() === "max-age" && /^-?\d+$/u.test(raw)) {
          expires = this.now() + Number(raw) * 1_000;
        } else if (key.toLowerCase() === "expires" && expires === undefined) {
          const date = Date.parse(raw);
          if (!Number.isNaN(date)) expires = date;
        }
      }
      if (expires !== undefined && expires <= this.now()) {
        this.cookies.delete(name);
      } else if (this.cookies.has(name) || this.cookies.size < MAX_COOKIES) {
        this.cookies.set(name, { value, expires });
      }
    }
  }

  private challenged(
    response: { status: number; headers: IncomingHttpHeaders; body: Buffer },
    url: URL,
  ): boolean {
    const contentType = first(response.headers["content-type"]).trim();
    const type = contentType.split(";", 1)[0]!.trim().toLowerCase();
    const text = textual(type) ? decode(response.body, contentType) : "";
    return (
      detectChallenge(
        this.source,
        { status: response.status, headers: response.headers, body: text },
        url,
      ) !== undefined
    );
  }

  private async exchange(request: SourceRequest): Promise<Exchange<SourceReply>> {
    const signal = this.signal(this.options.fetchTimeoutMs);
    const deadline = Date.now() + this.options.fetchTimeoutMs;
    let url = request.url;
    let method: string = request.method;
    let body = request.body;
    let navigation = true;
    for (let hop = 0; ; hop++) {
      const send = () => {
        const headers = this.headersFor(request, method);
        if (!navigation) {
          for (const name of Object.keys(headers)) {
            if (NAVIGATION_HEADERS.test(name)) delete headers[name];
          }
        }
        return this.options.transport(url, {
          method,
          headers,
          body,
          maxBytes: MAX_SOURCE_BODY_BYTES,
          signal,
          timeoutMs: Math.max(1_000, deadline - Date.now()),
        });
      };
      let response = await send();
      // Navigation headers over HTTP/1.1 are refused by Cloudflare, accepted over HTTP/2:
      // after a fallback to HTTP/1.1, repeat once without them.
      if (navigation && !response.httpVersion.startsWith("2") && this.challenged(response, url)) {
        navigation = false;
        response = await send();
      }
      this.storeCookies(response.headers);
      const contentType = first(response.headers["content-type"]).trim();
      const type = contentType.split(";", 1)[0]!.trim().toLowerCase();
      if (response.status >= 300 && response.status < 400) {
        const location = first(response.headers.location);
        let target: URL;
        try {
          target = new URL(location, url);
        } catch {
          throw new GatewayError("UPSTREAM_REDIRECT");
        }
        if (!location) throw new GatewayError("UPSTREAM_REDIRECT");
        if (detectChallenge(this.source, { status: 200, headers: {}, body: "" }, target)) {
          return { challenge: true };
        }
        const next = sourceUrl(this.source, target.href);
        if (!next || hop >= MAX_REDIRECTS) throw new GatewayError("UPSTREAM_REDIRECT");
        if (response.status === 303 || (method === "POST" && response.status <= 302)) {
          method = "GET";
          body = null;
        }
        url = next;
        continue;
      }
      const text = textual(type) ? decode(response.body, contentType) : "";
      const inspected = { status: response.status, headers: response.headers, body: text };
      if (detectChallenge(this.source, inspected, url)) return { challenge: true };
      if (!textual(type)) throw new GatewayError("UPSTREAM_INVALID");
      return {
        value: {
          status: response.status,
          url: url.href,
          headers: { "content-type": contentType || "text/html" },
          body: text,
        },
      };
    }
  }
}
