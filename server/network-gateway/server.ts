import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import { type GatewayConfig, MAX_PAGE, TOKEN_PATTERN } from "./config.ts";
import { createCurlTransport, type SourceFetch } from "./curl-transport.ts";
import { GatewayError } from "./errors.ts";
import { createHttpsProvider, type ProviderOptions } from "./https-provider.ts";
import { Semaphore, SourceSession } from "./session.ts";
import { createFlareSolverr, type Solver } from "./solver.ts";
import { parseImageRequest, parseSourceRequest, SOURCE_REGISTRY } from "./sources.ts";

const CATALOG_PATH = "/v1/juinjutsu/catalog";
const CACHE_MS = 30_000;
const MAX_CONCURRENT = 4;
const SOURCE_FETCH = /^\/v1\/sources\/([a-z\d-]{1,32})\/fetch$/u;
// Same envelope rules as /fetch, body `{"url": "..."}`; the reply is the image itself.
const SOURCE_IMAGE = /^\/v1\/sources\/([a-z\d-]{1,32})\/image$/u;
const MAX_ENVELOPE_BYTES = 64 * 1024;

interface GatewayOptions extends Pick<ProviderOptions, "request" | "resolve" | "signal"> {
  logger?: (event: Record<string, string | number>) => void;
  /** Replaces the FlareSolverr client built from the configuration (tests). */
  solver?: Solver;
  /** Replaces the curl transport of the source sessions (tests). */
  sourceFetch?: SourceFetch;
  /** Reported by /v1/status, e.g. "curl 8.14.1 OpenSSL/3.5.9". */
  sourceTransport?: string;
  now?: () => number;
  renewTimeoutMs?: number;
  cooldownMs?: number;
}

function digest(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

function authorized(request: IncomingMessage, expected: Buffer): boolean {
  const headers = request.headersDistinct.authorization;
  if (!headers || headers.length !== 1) return false;
  const [value] = headers;
  const token = value?.startsWith("Bearer ") ? value.slice(7) : "";
  return TOKEN_PATTERN.test(token) && timingSafeEqual(digest(token), expected);
}

function rateLimiter(burst: number, perMinute: number): () => boolean {
  let tokens = burst;
  let last = performance.now();
  return () => {
    const now = performance.now();
    tokens = Math.min(burst, tokens + ((now - last) * perMinute) / 60_000);
    last = now;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
}

function send(response: ServerResponse, status: number, body: string): void {
  response.writeHead(status, {
    "cache-control": "no-store",
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "x-content-type-options": "nosniff",
  });
  response.end(body);
}

function sendImage(response: ServerResponse, contentType: string, body: Buffer): void {
  response.writeHead(200, {
    "cache-control": "no-store",
    "content-type": contentType,
    "content-length": body.length,
    "x-content-type-options": "nosniff",
  });
  response.end(body);
}

function validateRequest(request: IncomingMessage): void {
  const fetchRoute =
    request.method === "POST" &&
    (SOURCE_FETCH.test(request.url ?? "") || SOURCE_IMAGE.test(request.url ?? ""));
  const length = request.headers["content-length"];
  if (
    (request.method !== "GET" && request.method !== "HEAD" && !fetchRoute) ||
    !request.url?.startsWith("/") ||
    request.url.length > 128 ||
    request.headers["transfer-encoding"] !== undefined ||
    request.headers.expect !== undefined ||
    (fetchRoute
      ? length === undefined ||
        !/^\d{1,6}$/u.test(length) ||
        Number(length) > MAX_ENVELOPE_BYTES ||
        request.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase() !==
          "application/json"
      : length !== undefined && length !== "0")
  ) {
    throw new GatewayError("INVALID_REQUEST");
  }
}

async function readEnvelope(request: IncomingMessage): Promise<unknown> {
  const expected = Number(request.headers["content-length"]);
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    total += chunk.length;
    if (total > expected) throw new GatewayError("INVALID_REQUEST");
    chunks.push(chunk);
  }
  if (total !== expected) throw new GatewayError("INVALID_REQUEST");
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new GatewayError("INVALID_REQUEST");
  }
}

function catalogPage(url: string): number {
  if (url.split("?", 1)[0] !== CATALOG_PATH) throw new GatewayError("NOT_FOUND");
  const page = Number(/^\?page=([1-9]\d?)$/u.exec(url.slice(CATALOG_PATH.length))?.[1]);
  if (!page || page > MAX_PAGE) throw new GatewayError("INVALID_REQUEST");
  return page;
}

export function createGateway(config: GatewayConfig, options: GatewayOptions = {}): Server {
  const expected = digest(config.token);
  const allowAuthenticated = rateLimiter(24, 120);
  // A chapter is dozens of images: their own budget, so pages and the iPhone are not starved.
  const allowImage = rateLimiter(48, 300);
  const allowUnauthorized = rateLimiter(10, 60);
  const cache = new Map<number, { body: string; expires: number }>();
  const pending = new Map<number, Promise<string>>();
  const metrics = { requests: 0, failures: 0, attempts: 0, cacheHits: 0, coalesced: 0 };
  const provider =
    config.catalog &&
    createHttpsProvider(config.catalog, config.timeoutMs, {
      ...options,
      onAttempt: () => {
        metrics.attempts++;
      },
    });

  const solver = options.solver ?? (config.solver && createFlareSolverr(config.solver));
  const renewalGate = new Semaphore(1, 16);
  const transport = options.sourceFetch ?? createCurlTransport({ resolve: options.resolve });
  const sessions = new Map(
    config.sources.map((id) => [
      id,
      new SourceSession(SOURCE_REGISTRY[id]!, {
        transport,
        solver: solver || undefined,
        renewalGate,
        fetchTimeoutMs: config.fetchTimeoutMs,
        renewTimeoutMs: options.renewTimeoutMs,
        cooldownMs: options.cooldownMs,
        now: options.now,
        signal: options.signal,
        logger: options.logger,
      }),
    ]),
  );

  function sourceStatus() {
    return Object.keys(SOURCE_REGISTRY).map((id) => ({
      id,
      enabled: sessions.has(id),
      solverConfigured: !!solver,
      // The source has an image route (POST /v1/sources/{id}/image).
      images: !!SOURCE_REGISTRY[id]!.images,
    }));
  }

  async function fetchCatalog(page: number): Promise<string> {
    if (!provider) throw new GatewayError("CATALOG_DISABLED");
    const cached = cache.get(page);
    if (cached && cached.expires > performance.now()) {
      metrics.cacheHits++;
      return cached.body;
    }
    cache.delete(page);
    const active = pending.get(page);
    if (active) {
      metrics.coalesced++;
      return active;
    }
    if (pending.size >= MAX_CONCURRENT) throw new GatewayError("BUSY");

    const load = provider(page);
    pending.set(page, load);
    try {
      const body = await load;
      cache.set(page, { body, expires: performance.now() + CACHE_MS });
      return body;
    } finally {
      pending.delete(page);
    }
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    metrics.requests++;
    const start = performance.now();
    let result = "OK";
    let status = 200;
    let logCatalog = false;
    let logSource: string | undefined;
    let logEvent = "source_fetch";
    try {
      validateRequest(request);
      const url = request.url ?? "";
      if (url === "/healthz" && request.method !== "POST") {
        return send(response, 200, '{"ok":true}');
      }
      const imageId = request.method === "POST" ? SOURCE_IMAGE.exec(url)?.[1] : undefined;
      const sourceId =
        request.method === "POST" ? (SOURCE_FETCH.exec(url)?.[1] ?? imageId) : undefined;
      const envelope = sourceId === undefined ? undefined : await readEnvelope(request);
      if (request.method !== "GET" && sourceId === undefined) {
        throw new GatewayError("INVALID_REQUEST");
      }
      if (!authorized(request, expected)) {
        throw new GatewayError(allowUnauthorized() ? "UNAUTHORIZED" : "RATE_LIMITED");
      }
      if (!(imageId !== undefined ? allowImage() : allowAuthenticated())) {
        throw new GatewayError("RATE_LIMITED");
      }
      if (options.signal?.aborted) throw new GatewayError("BUSY");
      if (imageId !== undefined) {
        const session = sessions.get(imageId);
        if (!session) throw new GatewayError("UNKNOWN_SOURCE");
        logSource = imageId;
        logEvent = "source_image";
        const image = await session.image(parseImageRequest(session.source, envelope));
        if (!response.destroyed) sendImage(response, image.contentType, image.body);
        return;
      }
      if (sourceId !== undefined) {
        const session = sessions.get(sourceId);
        if (!session) throw new GatewayError("UNKNOWN_SOURCE");
        logSource = sourceId;
        const reply = await session.fetch(parseSourceRequest(session.source, envelope));
        if (!response.destroyed) send(response, 200, JSON.stringify(reply));
        return;
      }
      if (url === "/v1/status") {
        return send(
          response,
          200,
          JSON.stringify({
            ok: true,
            catalogEnabled: !!provider,
            sources: sourceStatus(),
            sourceTransport: sessions.size ? (options.sourceTransport ?? null) : null,
          }),
        );
      }
      if (url === "/v1/metrics") {
        return send(
          response,
          200,
          JSON.stringify({
            ...metrics,
            inFlight: pending.size,
            sources: Object.fromEntries(
              [...sessions].map(([id, session]) => [id, session.metrics()]),
            ),
          }),
        );
      }
      const page = catalogPage(url);
      logCatalog = true;
      const body = await fetchCatalog(page);
      if (!response.destroyed) send(response, 200, body);
    } catch (error) {
      const failure = error instanceof GatewayError ? error : new GatewayError("INTERNAL_ERROR");
      metrics.failures++;
      result = failure.code;
      status = failure.status;
      if (response.destroyed) return;
      if (failure.code === "INVALID_REQUEST" || (request.method === "POST" && !request.complete)) {
        response.setHeader("connection", "close");
      }
      if (failure.code === "UNAUTHORIZED") response.setHeader("www-authenticate", "Bearer");
      if (failure.retryAfter !== undefined) response.setHeader("retry-after", failure.retryAfter);
      else if (failure.code === "RATE_LIMITED" || failure.code === "BUSY")
        response.setHeader("retry-after", "1");
      send(response, failure.status, JSON.stringify({ error: failure.code }));
    } finally {
      if (logSource !== undefined) {
        options.logger?.({
          event: logEvent,
          source: logSource,
          status,
          elapsedMs: Math.round(performance.now() - start),
          result,
        });
      }
      if (logCatalog) {
        options.logger?.({
          event: "catalog",
          status,
          elapsedMs: Math.round(performance.now() - start),
          result,
        });
      }
    }
  }

  const server = createServer(
    {
      maxHeaderSize: 8 * 1024,
      headersTimeout: 5_000,
      requestTimeout: 5_000,
      connectionsCheckingInterval: 1_000,
      keepAliveTimeout: 2_000,
    },
    (request, response) => {
      void handle(request, response);
    },
  );
  server.maxConnections = 64;
  server.maxRequestsPerSocket = 50;
  // A session renewal can keep a source request silent for up to 75 s plus two fetches.
  server.setTimeout(120_000, (socket) => socket.destroy());
  server.on("clientError", (_error, socket) => {
    socket.destroy();
  });
  // Overriding Node's automatic 100 Continue prevents requests with bodies from reaching a route.
  server.on("checkContinue", (request, response) => {
    void handle(request, response);
  });
  server.on("checkExpectation", (request, response) => {
    void handle(request, response);
  });
  server.once("close", () => {
    cache.clear();
  });
  return server;
}
