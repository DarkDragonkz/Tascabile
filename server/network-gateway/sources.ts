import { isIP } from "node:net";

import { GatewayError } from "./errors.ts";

export type SourceMethod = "GET" | "POST";

export interface PathRule {
  readonly methods: readonly SourceMethod[];
  /** Matched against the normalized `pathname + search` of the requested URL. */
  readonly pattern: RegExp;
}

/**
 * A source the gateway may fetch for. Everything here is server configuration: the client
 * names a source and a URL, never a host list, a solver URL or solver parameters.
 */
export interface SourceDefinition {
  readonly id: string;
  /** Exact hostnames, HTTPS on port 443 only. */
  readonly hosts: readonly string[];
  readonly rules: readonly PathRule[];
  /** Page FlareSolverr opens to obtain the session cookies. */
  readonly warmUpUrl: string;
  readonly waitInSeconds: number;
  /** Fixed request headers, as the native extension sends them. */
  readonly headers: Readonly<Record<string, string>>;
  /** Positive marker of a real page: the warm-up response must match it. */
  readonly validPage: RegExp;
  /** Substrings of anti-bot interstitials served with a 2xx/4xx status. */
  readonly challengeMarkers: readonly string[];
  /** Paths that only serve a verification (redirect targets included). */
  readonly challengePaths: readonly string[];
  /**
   * Images the gateway may download for clients whose own TLS fingerprint is refused
   * (`POST /v1/sources/{id}/image`). Exact host and a pattern on `pathname + search`.
   * Absent: the source has no image route.
   */
  readonly images?: readonly ImageRule[];
}

export interface ImageRule {
  readonly host: string;
  readonly pattern: RegExp;
}

const BATCAVE_ORIGIN = "https://batcave.biz";

// Requests the BatCave extension makes (src/Batcave/main.ts).
const BATCAVE: SourceDefinition = {
  id: "batcave",
  hosts: ["batcave.biz"],
  rules: [
    // Home (session warm-up) and the paginated front page behind "Latest Updates".
    { methods: ["GET"], pattern: /^\/(?:page\/\d{1,5}\/?)?$/u },
    // Archive; POST carries the DLE sort form.
    { methods: ["GET", "POST"], pattern: /^\/comix\/(?:page\/\d{1,5}\/)?$/u },
    // Text search, the query is one encoded path segment.
    { methods: ["GET"], pattern: /^\/search\/[^/?#]{1,256}(?:\/page\/\d{1,5})?\/?$/u },
    // Year filters, optionally sorted with POST.
    {
      methods: ["GET", "POST"],
      pattern:
        /^\/ComicList\/(?:(?:y\[(?:from|to)\]=\d{1,4}|g=\d{1,5})\/){1,4}(?:page\/\d{1,5}\/)?$/u,
    },
    // Series pages: DLE article URLs.
    { methods: ["GET"], pattern: /^\/\d{1,9}-[^/?#]{1,300}\.html$/u },
    // Chapter images list.
    {
      methods: ["POST"],
      pattern: /^\/engine\/ajax\/controller\.php\?mod=api&action=reader\/getChapterData$/u,
    },
  ],
  warmUpUrl: `${BATCAVE_ORIGIN}/`,
  waitInSeconds: 5,
  headers: {
    referer: `${BATCAVE_ORIGIN}/`,
    origin: BATCAVE_ORIGIN,
    accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
    "accept-language": "en-US,en;q=0.5",
    // The site's search rejects requests that do not look like a top-level navigation.
    "sec-fetch-dest": "document",
    "sec-fetch-mode": "navigate",
    "sec-fetch-site": "none",
    "sec-fetch-user": "?1",
  },
  validPage: /<title>[^<]*BatCave\.biz[^<]*<\/title>/iu,
  challengeMarkers: [
    // DLE proof-of-work page.
    '"POST", "/_v"',
    "pow_nonce",
    // DLE guard interstitial ("JavaScript is required to access the site").
    "Для доступа к сайту необходимо включить JavaScript",
  ],
  challengePaths: ["/_c"],
  images: [
    // Chapter pages from the reader API, e.g. /img/34/33758/276264/1-<hash>.jpg?s=<signature>.
    {
      host: "img.batcave.biz",
      pattern:
        /^\/img\/\d{1,6}\/\d{1,9}\/\d{1,9}\/\d{1,4}-[\da-f]{8,64}\.(?:jpe?g|png|webp|gif)(?:\?s=[\w-]{1,128})?$/u,
    },
    // Covers and thumbnails of the listings and series pages.
    { host: "batcave.biz", pattern: /^\/uploads\/[\w/.-]{1,256}\.(?:jpe?g|png|webp|gif)$/u },
  ],
};

export const SOURCE_REGISTRY: Readonly<Record<string, SourceDefinition>> = {
  batcave: BATCAVE,
};

export function parseSourceList(value: string | undefined): string[] {
  if (!value?.trim()) return [];
  const ids = value.split(",").map((id) => id.trim().toLowerCase());
  for (const id of ids) {
    if (!Object.hasOwn(SOURCE_REGISTRY, id)) throw new Error("Unknown gateway source");
  }
  return [...new Set(ids)];
}

const FORWARDED_HEADERS = new Set(["content-type", "accept", "referer", "x-requested-with"]);
const MAX_URL_LENGTH = 2_048;
export const MAX_REQUEST_BODY_CHARS = 16 * 1024;

export interface SourceRequest {
  method: SourceMethod;
  url: URL;
  headers: Record<string, string>;
  body: string | null;
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Parses a URL that belongs to the source, or undefined. */
export function sourceUrl(source: SourceDefinition, value: string): URL | undefined {
  if (value.length > MAX_URL_LENGTH) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port !== "" ||
    isIP(url.hostname.replace(/^\[|\]$/gu, "")) !== 0 ||
    !source.hosts.includes(url.hostname)
  ) {
    return undefined;
  }
  url.hash = "";
  return url;
}

/** Parses an image URL allowed by the source's image rules, or undefined. */
export function imageUrl(source: SourceDefinition, value: unknown): URL | undefined {
  if (typeof value !== "string" || value.length > MAX_URL_LENGTH || !source.images)
    return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port !== "" ||
    isIP(url.hostname.replace(/^\[|\]$/gu, "")) !== 0 ||
    url.pathname.includes("..")
  ) {
    return undefined;
  }
  url.hash = "";
  const target = `${url.pathname}${url.search}`;
  return source.images.some((rule) => rule.host === url.hostname && rule.pattern.test(target))
    ? url
    : undefined;
}

/** Validates the image envelope `{"url": "..."}`. Every refusal is INVALID_REQUEST. */
export function parseImageRequest(source: SourceDefinition, value: unknown): URL {
  if (!object(value) || Object.keys(value).some((key) => key !== "url")) {
    throw new GatewayError("INVALID_REQUEST");
  }
  const url = imageUrl(source, value.url);
  if (!url) throw new GatewayError("INVALID_REQUEST");
  return url;
}

export function allowedPath(source: SourceDefinition, method: SourceMethod, url: URL): boolean {
  const target = `${url.pathname}${url.search}`;
  return source.rules.some((rule) => rule.methods.includes(method) && rule.pattern.test(target));
}

/** Validates the client envelope. Every refusal is the same INVALID_REQUEST. */
export function parseSourceRequest(source: SourceDefinition, value: unknown): SourceRequest {
  const invalid = new GatewayError("INVALID_REQUEST");
  if (
    !object(value) ||
    Object.keys(value).some((key) => !["method", "url", "headers", "body"].includes(key))
  ) {
    throw invalid;
  }
  const { method, url: rawUrl, headers: rawHeaders, body } = value;
  if ((method !== "GET" && method !== "POST") || typeof rawUrl !== "string") throw invalid;
  const url = sourceUrl(source, rawUrl);
  if (!url || !allowedPath(source, method, url)) throw invalid;
  if (body !== undefined && body !== null) {
    if (method === "GET" || typeof body !== "string" || body.length > MAX_REQUEST_BODY_CHARS) {
      throw invalid;
    }
  }
  if (rawHeaders !== undefined && !object(rawHeaders)) throw invalid;
  const headers: Record<string, string> = {};
  for (const [name, headerValue] of Object.entries(rawHeaders ?? {})) {
    const key = name.toLowerCase();
    // Anything outside the list is dropped, not forwarded.
    if (!FORWARDED_HEADERS.has(key)) continue;
    if (typeof headerValue !== "string" || !/^[\x20-\x7e]{1,512}$/u.test(headerValue)) {
      throw invalid;
    }
    if (key === "referer" && !sourceUrl(source, headerValue)) continue;
    headers[key] = headerValue;
  }
  return { method, url, headers, body: typeof body === "string" ? body : null };
}
