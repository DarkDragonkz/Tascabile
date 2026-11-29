import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import { type GatewayConfig, MAX_PAGE, TOKEN_PATTERN } from "./config.ts";
import { GatewayError } from "./errors.ts";
import { createHttpsProvider, type ProviderOptions } from "./https-provider.ts";

const CATALOG_PATH = "/v1/juinjutsu/catalog";
const CACHE_MS = 30_000;
const MAX_CONCURRENT = 4;

interface GatewayOptions extends Pick<ProviderOptions, "request" | "resolve" | "signal"> {
  logger?: (event: { event: string; status: number; elapsedMs: number; result: string }) => void;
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

function validateRequest(request: IncomingMessage): void {
  if (
    (request.method !== "GET" && request.method !== "HEAD") ||
    !request.url?.startsWith("/") ||
    request.url.length > 128 ||
    request.headers["transfer-encoding"] !== undefined ||
    (request.headers["content-length"] !== undefined &&
      request.headers["content-length"] !== "0") ||
    request.headers.expect !== undefined
  ) {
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
    try {
      validateRequest(request);
      const url = request.url ?? "";
      if (url === "/healthz") return send(response, 200, '{"ok":true}');
      if (request.method !== "GET") throw new GatewayError("INVALID_REQUEST");
      if (!authorized(request, expected)) {
        throw new GatewayError(allowUnauthorized() ? "UNAUTHORIZED" : "RATE_LIMITED");
      }
      if (!allowAuthenticated()) throw new GatewayError("RATE_LIMITED");
      if (options.signal?.aborted) throw new GatewayError("BUSY");
      if (url === "/v1/status") {
        return send(response, 200, JSON.stringify({ ok: true, catalogEnabled: !!provider }));
      }
      if (url === "/v1/metrics") {
        return send(response, 200, JSON.stringify({ ...metrics, inFlight: pending.size }));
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
      if (failure.code === "INVALID_REQUEST") response.setHeader("connection", "close");
      if (failure.code === "UNAUTHORIZED") response.setHeader("www-authenticate", "Bearer");
      if (failure.retryAfter !== undefined) response.setHeader("retry-after", failure.retryAfter);
      else if (failure.code === "RATE_LIMITED" || failure.code === "BUSY")
        response.setHeader("retry-after", "1");
      send(response, failure.status, JSON.stringify({ error: failure.code }));
    } finally {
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
  server.setTimeout(15_000, (socket) => socket.destroy());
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
