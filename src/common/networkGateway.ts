import type { Request, Response } from "@paperback/types";

import { RequestCache } from "./requestCache";

// Paperback keeps state per extension: every source has its own copy of these keys.
const PREFIX = "tascabile.networkGateway.";
const MODE_KEY = `${PREFIX}enabled`;
const CONNECTION_KEY = `${PREFIX}connection`;
const REQUEST_TIMEOUT_SECONDS = 5;
const CATALOG_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 512 * 1024;
const PAUSE_AFTER_FAILURE_MS = 30_000;
// A first request may wait for the gateway to renew the source session.
const SOURCE_TIMEOUT_SECONDS = 45;
// 4 MiB of page text, JSON-escaped.
const MAX_SOURCE_RESPONSE_BYTES = 8 * 1024 * 1024;

export type GatewayStatus =
  | "unchecked"
  | "configured"
  | "ready"
  | "disabled"
  | "unconfigured"
  | "authentication"
  | "verification"
  | "denied"
  | "unavailable"
  | "invalid"
  | "busy"
  | "limited"
  | "solverMissing"
  | "solverDown"
  | "pageFailed";

const STATUS_LABELS: Record<GatewayStatus, string> = {
  unchecked: "Da verificare",
  configured: "Gateway raggiungibile, catalogo configurato",
  ready: "Catalogo disponibile via gateway",
  disabled: "Catalogo disabilitato sul gateway",
  unconfigured: "Inserisci indirizzo HTTPS e token validi",
  authentication: "Token rifiutato dal gateway",
  verification: "La fonte richiede una verifica. Prova il percorso nativo.",
  denied: "Accesso negato dalla fonte. Prova il percorso nativo.",
  unavailable: "Gateway o servizio di catalogo non raggiungibile",
  invalid: "Risposta del gateway non valida",
  busy: "Una richiesta al gateway è già in corso",
  limited: "Limite di richieste raggiunto. Prova il percorso nativo.",
  solverMissing: "Gateway senza servizio di verifica: resta il percorso nativo",
  solverDown: "Servizio di verifica non disponibile: uso il percorso nativo",
  pageFailed: "Gateway attivo: ultima pagina caricata dal percorso nativo",
};

class GatewayFailure extends Error {
  /** `pageOnly`: this address failed, the gateway and its session still work. */
  constructor(
    readonly status: GatewayStatus,
    readonly pageOnly = false,
  ) {
    super(STATUS_LABELS[status]);
  }
}

const PAGE_ERRORS: readonly unknown[] = [
  "INVALID_REQUEST",
  "ACCESS_DENIED",
  "UPSTREAM_UNAVAILABLE",
  "UPSTREAM_TIMEOUT",
  "UPSTREAM_INVALID",
  "UPSTREAM_REDIRECT",
  "UPSTREAM_TOO_LARGE",
];

function gatewayOrigin(value: string): string | undefined {
  // A DNS name and an HTTPS origin. The deployment serves the API at the root.
  const match =
    /^https:\/\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,63})(?::([1-9]\d{0,4}))?\/?$/iu.exec(
      value.trim(),
    );
  if (!match || match[1]!.length > 253 || Number(match[2]) > 65_535) return undefined;
  const port = match[2] && match[2] !== "443" ? `:${match[2]}` : "";
  return `https://${match[1]!.toLowerCase()}${port}`;
}

function validToken(value: string): boolean {
  return /^[a-f0-9]{64}$/iu.test(value);
}

function readConnection(): { origin: string; token: string } | undefined {
  const value = Application.getSecureState(CONNECTION_KEY);
  if (!value || typeof value !== "object" || !("origin" in value) || !("token" in value))
    return undefined;
  const { origin, token } = value;
  if (
    typeof origin !== "string" ||
    gatewayOrigin(origin) !== origin ||
    typeof token !== "string" ||
    !validToken(token)
  )
    return undefined;
  return { origin, token };
}

function failureFor(status: number, data: unknown): GatewayFailure {
  const code = data && typeof data === "object" && "error" in data ? data.error : undefined;
  const pageOnly = PAGE_ERRORS.includes(code);
  if (status === 401) return new GatewayFailure("authentication");
  if (code === "HUMAN_VERIFICATION_REQUIRED") return new GatewayFailure("verification");
  if (code === "ACCESS_DENIED" || status === 403) return new GatewayFailure("denied", pageOnly);
  if (code === "CATALOG_DISABLED" || code === "UNKNOWN_SOURCE")
    return new GatewayFailure("disabled");
  if (code === "SOLVER_UNAVAILABLE" || code === "SOLVER_COOLDOWN")
    return new GatewayFailure("solverDown");
  if (code === "UPSTREAM_INVALID" || code === "UPSTREAM_REDIRECT" || code === "UPSTREAM_TOO_LARGE")
    return new GatewayFailure("invalid", pageOnly);
  if (status === 429 || code === "UPSTREAM_RATE_LIMITED" || code === "BUSY") {
    return new GatewayFailure("limited");
  }
  return new GatewayFailure("unavailable", pageOnly);
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function utf8Encode(text: string): ArrayBuffer {
  if (typeof TextEncoder !== "undefined") {
    const encoded = new TextEncoder().encode(text);
    return encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
  }
  // Paperback's JavaScriptCore context does not promise TextEncoder.
  const bytes = new Uint8Array(text.length * 3);
  let length = 0;
  for (let index = 0; index < text.length; index++) {
    let code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        index++;
      }
    }
    if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd;
    if (code < 0x80) {
      bytes[length++] = code;
    } else if (code < 0x800) {
      bytes[length++] = 0xc0 | (code >> 6);
      bytes[length++] = 0x80 | (code & 0x3f);
    } else if (code < 0x10000) {
      bytes[length++] = 0xe0 | (code >> 12);
      bytes[length++] = 0x80 | ((code >> 6) & 0x3f);
      bytes[length++] = 0x80 | (code & 0x3f);
    } else {
      bytes[length++] = 0xf0 | (code >> 18);
      bytes[length++] = 0x80 | ((code >> 12) & 0x3f);
      bytes[length++] = 0x80 | ((code >> 6) & 0x3f);
      bytes[length++] = 0x80 | (code & 0x3f);
    }
  }
  return bytes.buffer.slice(0, length);
}

interface GatewayRequestOptions {
  method?: "GET" | "POST";
  body?: string;
  timeoutSeconds?: number;
  maxBytes?: number;
}

/** Connection settings, diagnosis and the authenticated transport shared by every use. */
export abstract class GatewayConnection {
  protected status: GatewayStatus = "unchecked";
  protected retryAfter = 0;
  protected generation = 0;
  private readonly active = new Map<string, number>();
  private activeAuthorization?: string;

  constructor(
    private readonly labels: Partial<Record<GatewayStatus, string>> = {},
    private readonly exclusive = false,
  ) {}

  get enabled(): boolean {
    return Application.getState(MODE_KEY) === true;
  }

  get origin(): string {
    return readConnection()?.origin ?? "";
  }

  get hasToken(): boolean {
    return readConnection() !== undefined;
  }

  get statusLabel(): string {
    return this.labels[this.status] ?? STATUS_LABELS[this.status];
  }

  setEnabled(value: boolean): void {
    Application.setState(value, MODE_KEY);
    this.clear();
  }

  configure(address: string, accessToken: string): void {
    const origin = gatewayOrigin(address);
    if (!origin) {
      throw new Error(
        "Inserisci un indirizzo HTTPS, anche con porta (es. https://example.ddns.net:8445), senza percorso.",
      );
    }
    const current = readConnection();
    const token = accessToken.trim() || (current?.origin === origin ? current.token : "");
    if (!validToken(token)) {
      throw new Error("Inserisci un token esadecimale di 64 caratteri per questo indirizzo.");
    }
    Application.setSecureState({ origin, token }, CONNECTION_KEY);
    this.clear();
  }

  reset(): void {
    Application.setState(false, MODE_KEY);
    Application.setSecureState(null, CONNECTION_KEY);
    this.clear();
  }

  clear(): void {
    this.generation++;
    this.retryAfter = 0;
    this.status = "unchecked";
  }

  async handleRedirect(proposed: Request, response: Response): Promise<Request | undefined> {
    // Cancel gateway redirects through the native Paperback handler.
    const authorization = this.activeAuthorization;
    if (this.active.size === 0 || !authorization) return proposed;
    const carriesToken = Object.entries(proposed.headers ?? {}).some(
      ([key, value]) => key.toLowerCase() === "authorization" && value === authorization,
    );
    return this.active.has(response.url) || carriesToken ? undefined : proposed;
  }

  isGatewayRequest(request: Request): boolean {
    return this.active.has(request.url);
  }

  async check(): Promise<void> {
    const generation = this.generation;
    try {
      const data = await this.request("/v1/status");
      if (!object(data) || data.ok !== true) throw new GatewayFailure("invalid");
      const status = this.statusFrom(data);
      if (generation === this.generation) {
        this.status = status;
        this.retryAfter = 0;
      }
    } catch (error) {
      this.recordFailure(error, generation);
    }
  }

  /** Reads `/v1/status` for this use; throws a GatewayFailure when it is malformed. */
  protected abstract statusFrom(data: Record<string, unknown>): GatewayStatus;

  protected invalid(): Error {
    return new GatewayFailure("invalid");
  }

  protected recordFailure(error: unknown, generation: number): void {
    if (generation !== this.generation) return;
    this.status = error instanceof GatewayFailure ? error.status : "invalid";
    if (this.status !== "busy") this.retryAfter = Date.now() + PAUSE_AFTER_FAILURE_MS;
  }

  protected markReady(generation: number): void {
    if (generation !== this.generation) return;
    this.status = "ready";
    this.retryAfter = 0;
  }

  protected get paused(): boolean {
    return this.retryAfter > Date.now();
  }

  protected async request(
    path: string,
    {
      method = "GET",
      body,
      timeoutSeconds = REQUEST_TIMEOUT_SECONDS,
      maxBytes = MAX_RESPONSE_BYTES,
    }: GatewayRequestOptions = {},
  ): Promise<unknown> {
    const connection = readConnection();
    if (!connection) throw new GatewayFailure("unconfigured");
    const { origin, token } = connection;
    if (timeoutSeconds <= 0) throw new GatewayFailure("unavailable");
    if (this.exclusive && this.active.size > 0) throw new GatewayFailure("busy");
    const url = `${origin}${path}`;
    const authorization = `Bearer ${token}`;
    this.active.set(url, (this.active.get(url) ?? 0) + 1);
    this.activeAuthorization = authorization;
    const generation = this.generation;
    const request = Promise.resolve()
      .then(async () => {
        if (generation !== this.generation) throw new GatewayFailure("unconfigured");
        try {
          return await Application.scheduleRequest({
            url,
            method,
            headers: {
              authorization,
              accept: "application/json",
              ...(body === undefined ? {} : { "content-type": "application/json" }),
            },
            ...(body === undefined ? {} : { body }),
          });
        } catch {
          throw new GatewayFailure("unavailable");
        }
      })
      .finally(() => {
        const count = (this.active.get(url) ?? 1) - 1;
        if (count > 0) this.active.set(url, count);
        else this.active.delete(url);
        if (this.active.size === 0) this.activeAuthorization = undefined;
      });
    const [response, bytes] = await Promise.race([
      request,
      Application.sleep(timeoutSeconds).then(() => {
        throw new GatewayFailure("unavailable");
      }),
    ]);
    if (response.url !== url || bytes.byteLength > maxBytes) throw new GatewayFailure("invalid");
    const type = Object.entries(response.headers).find(
      ([key]) => key.toLowerCase() === "content-type",
    )?.[1];
    if (type?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
      throw response.status === 200
        ? new GatewayFailure("invalid")
        : failureFor(response.status, undefined);
    }
    let data: unknown;
    try {
      data = JSON.parse(Application.arrayBufferToUTF8String(bytes));
    } catch {
      throw new GatewayFailure("invalid");
    }
    if (response.status !== 200) throw failureFor(response.status, data);
    return data;
  }
}

/** Juin Jutsu: catalogue and local search through an authorized FoOlSlide endpoint. */
export class NetworkGateway<T> extends GatewayConnection {
  private readonly cache = new RequestCache<T>();

  constructor() {
    // One request at a time, as before the shared base existed.
    super({}, true);
  }

  override clear(): void {
    super.clear();
    this.cache.clear();
  }

  protected statusFrom(data: Record<string, unknown>): GatewayStatus {
    if (typeof data.catalogEnabled !== "boolean") throw this.invalid();
    return data.catalogEnabled ? "configured" : "disabled";
  }

  async load(
    gatewayLoad: (request: (path: string) => Promise<unknown>) => Promise<T>,
    nativeLoad: () => Promise<T>,
  ): Promise<T> {
    if (!this.enabled || this.paused) return nativeLoad();
    const generation = this.generation;
    try {
      const result = await this.cache.get("catalog", 300, async () => {
        const deadline = Date.now() + CATALOG_TIMEOUT_MS;
        const result = await gatewayLoad((path) => {
          if (generation !== this.generation) throw new GatewayFailure("unconfigured");
          return this.request(path, {
            timeoutSeconds: Math.min(REQUEST_TIMEOUT_SECONDS, (deadline - Date.now()) / 1000),
          });
        });
        this.markReady(generation);
        return result;
      });
      if (generation === this.generation) return result;
    } catch (error) {
      this.recordFailure(error, generation);
    }
    return nativeLoad();
  }
}

const FORWARDED_HEADERS = ["content-type", "accept", "referer", "x-requested-with"];

/**
 * Pages of a source fetched by the gateway with its own session (`/v1/sources/{id}/fetch`).
 * Images and other hosts stay native. Any gateway failure repeats the same request natively,
 * where the source's Cloudflare handling and banner apply as before.
 */
export class SourceGateway extends GatewayConnection {
  constructor(
    private readonly sourceId: string,
    private readonly hosts: readonly string[],
  ) {
    super({
      configured: "Gateway raggiungibile, fonte abilitata",
      ready: "Pagine della fonte caricate via gateway",
      disabled: "Fonte non abilitata sul gateway",
      unavailable: "Gateway non raggiungibile: uso il percorso nativo",
    });
  }

  protected statusFrom(data: Record<string, unknown>): GatewayStatus {
    if (data.sources === undefined) return "disabled";
    if (!Array.isArray(data.sources)) throw this.invalid();
    const entry: unknown = data.sources.find(
      (candidate: unknown) => object(candidate) && candidate.id === this.sourceId,
    );
    if (!object(entry) || entry.enabled !== true) return "disabled";
    return entry.solverConfigured === true ? "configured" : "solverMissing";
  }

  /** One bad address must not send the source's other pages to the native path. */
  protected override recordFailure(error: unknown, generation: number): void {
    if (!(error instanceof GatewayFailure) || !error.pageOnly) {
      super.recordFailure(error, generation);
    } else if (generation === this.generation) {
      this.status = "pageFailed";
    }
  }

  /** Only page requests to the source's own hosts, while the gateway is on and not paused. */
  routes(request: Request): boolean {
    if (!this.enabled || this.paused || !this.hasToken) return false;
    const method = (request.method || "GET").toUpperCase();
    if (method !== "GET" && method !== "POST") return false;
    if (request.body !== undefined && typeof request.body !== "string") return false;
    if (method === "GET" && request.body !== undefined) return false;
    const host = /^https:\/\/([^/?#:@]+)(?:[/?#]|$)/iu.exec(request.url)?.[1]?.toLowerCase();
    return host !== undefined && this.hosts.includes(host);
  }

  async schedule(request: Request): Promise<[Response, ArrayBuffer]> {
    if (!this.routes(request)) return Application.scheduleRequest(request);
    const generation = this.generation;
    try {
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(request.headers ?? {})) {
        if (FORWARDED_HEADERS.includes(name.toLowerCase())) headers[name.toLowerCase()] = value;
      }
      const data = await this.request(`/v1/sources/${this.sourceId}/fetch`, {
        method: "POST",
        body: JSON.stringify({
          method: (request.method || "GET").toUpperCase(),
          url: request.url,
          headers,
          body: typeof request.body === "string" ? request.body : null,
        }),
        timeoutSeconds: SOURCE_TIMEOUT_SECONDS,
        maxBytes: MAX_SOURCE_RESPONSE_BYTES,
      });
      const result = this.rebuild(request, data);
      this.markReady(generation);
      return result;
    } catch (error) {
      this.recordFailure(error, generation);
    }
    return Application.scheduleRequest(request);
  }

  private rebuild(request: Request, data: unknown): [Response, ArrayBuffer] {
    if (
      !object(data) ||
      typeof data.status !== "number" ||
      !Number.isInteger(data.status) ||
      data.status < 100 ||
      data.status > 599 ||
      typeof data.body !== "string" ||
      !object(data.headers) ||
      typeof data.headers["content-type"] !== "string"
    ) {
      throw this.invalid();
    }
    const finalUrl =
      typeof data.url === "string" &&
      this.hosts.includes(/^https:\/\/([^/?#:@]+)(?:[/?#]|$)/iu.exec(data.url)?.[1] ?? "")
        ? data.url
        : request.url;
    const contentType = data.headers["content-type"];
    return [
      {
        url: finalUrl,
        status: data.status,
        headers: { "content-type": contentType },
        mimeType: contentType.split(";", 1)[0]?.trim(),
        cookies: [],
      },
      utf8Encode(data.body),
    ];
  }
}
