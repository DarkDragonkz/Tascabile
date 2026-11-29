import type { Request, Response } from "@paperback/types";

import { RequestCache } from "./requestCache";

const PREFIX = "tascabile.networkGateway.";
const MODE_KEY = `${PREFIX}enabled`;
const CONNECTION_KEY = `${PREFIX}connection`;
const REQUEST_TIMEOUT_SECONDS = 5;
const CATALOG_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 512 * 1024;

type GatewayStatus =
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
  | "limited";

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
};

class GatewayFailure extends Error {
  constructor(readonly status: GatewayStatus) {
    super(STATUS_LABELS[status]);
  }
}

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
  if (status === 401) return new GatewayFailure("authentication");
  if (code === "HUMAN_VERIFICATION_REQUIRED") return new GatewayFailure("verification");
  if (code === "ACCESS_DENIED" || status === 403) return new GatewayFailure("denied");
  if (code === "CATALOG_DISABLED") return new GatewayFailure("disabled");
  if (code === "UPSTREAM_INVALID" || code === "UPSTREAM_REDIRECT")
    return new GatewayFailure("invalid");
  if (status === 429 || code === "UPSTREAM_RATE_LIMITED" || code === "BUSY") {
    return new GatewayFailure("limited");
  }
  return new GatewayFailure("unavailable");
}

export class NetworkGateway<T> {
  private readonly cache = new RequestCache<T>();
  private status: GatewayStatus = "unchecked";
  private active?: { url: string; authorization: string };
  private retryAfter = 0;
  private generation = 0;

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
    return STATUS_LABELS[this.status];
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
    this.cache.clear();
    this.retryAfter = 0;
    this.status = "unchecked";
  }

  async handleRedirect(proposed: Request, response: Response): Promise<Request | undefined> {
    // Cancel gateway redirects through the native Paperback handler.
    const active = this.active;
    if (!active) return proposed;
    const carriesToken = Object.entries(proposed.headers ?? {}).some(
      ([key, value]) => key.toLowerCase() === "authorization" && value === active.authorization,
    );
    return response.url === active.url || carriesToken ? undefined : proposed;
  }

  isGatewayRequest(request: Request): boolean {
    return request.url === this.active?.url;
  }

  async check(): Promise<void> {
    const generation = this.generation;
    try {
      const data = await this.request("/v1/status");
      if (
        !data ||
        typeof data !== "object" ||
        !("ok" in data) ||
        data.ok !== true ||
        !("catalogEnabled" in data) ||
        typeof data.catalogEnabled !== "boolean"
      ) {
        throw new GatewayFailure("invalid");
      }
      if (generation === this.generation) {
        this.status = data.catalogEnabled ? "configured" : "disabled";
        this.retryAfter = 0;
      }
    } catch (error) {
      this.recordFailure(error, generation);
    }
  }

  async load(
    gatewayLoad: (request: (path: string) => Promise<unknown>) => Promise<T>,
    nativeLoad: () => Promise<T>,
  ): Promise<T> {
    if (!this.enabled || this.retryAfter > Date.now()) return nativeLoad();
    const generation = this.generation;
    try {
      const result = await this.cache.get("catalog", 300, async () => {
        const deadline = Date.now() + CATALOG_TIMEOUT_MS;
        const result = await gatewayLoad((path) => {
          if (generation !== this.generation) throw new GatewayFailure("unconfigured");
          return this.request(path, (deadline - Date.now()) / 1000);
        });
        if (generation === this.generation) {
          this.status = "ready";
          this.retryAfter = 0;
        }
        return result;
      });
      if (generation === this.generation) return result;
    } catch (error) {
      this.recordFailure(error, generation);
    }
    return nativeLoad();
  }

  private recordFailure(error: unknown, generation: number): void {
    if (generation !== this.generation) return;
    this.status = error instanceof GatewayFailure ? error.status : "invalid";
    if (this.status !== "busy") this.retryAfter = Date.now() + 30_000;
  }

  private async request(
    path: string,
    remainingSeconds = REQUEST_TIMEOUT_SECONDS,
  ): Promise<unknown> {
    const connection = readConnection();
    if (!connection) throw new GatewayFailure("unconfigured");
    const { origin, token } = connection;
    if (remainingSeconds <= 0) throw new GatewayFailure("unavailable");
    if (this.active) throw new GatewayFailure("busy");
    const url = `${origin}${path}`;
    const authorization = `Bearer ${token}`;
    this.active = { url, authorization };
    const generation = this.generation;
    const request = Promise.resolve()
      .then(async () => {
        if (generation !== this.generation) throw new GatewayFailure("unconfigured");
        try {
          return await Application.scheduleRequest({
            url,
            method: "GET",
            headers: { authorization, accept: "application/json" },
          });
        } catch {
          throw new GatewayFailure("unavailable");
        }
      })
      .finally(() => {
        this.active = undefined;
      });
    const [response, bytes] = await Promise.race([
      request,
      Application.sleep(Math.min(REQUEST_TIMEOUT_SECONDS, remainingSeconds)).then(() => {
        throw new GatewayFailure("unavailable");
      }),
    ]);
    if (response.url !== url || bytes.byteLength > MAX_RESPONSE_BYTES)
      throw new GatewayFailure("invalid");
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
