import { GatewayError } from "./errors.ts";

export interface SolverCookie {
  name: string;
  value: string;
  domain: string;
  /** Seconds since the epoch, when FlareSolverr reports one. */
  expires?: number;
}

export interface SolverSolution {
  status: number;
  url: string;
  userAgent: string;
  cookies: SolverCookie[];
  response: string;
}

export type Solver = (
  url: string,
  waitInSeconds: number,
  signal: AbortSignal,
) => Promise<SolverSolution>;

// FlareSolverr returns the whole page inside its JSON answer.
const MAX_SOLVER_BYTES = 16 * 1024 * 1024;
const SOLVER_MAX_TIMEOUT_MS = 60_000;

/** `http(s)://host[:port]/v1`, the only private destination the gateway may reach. */
export function parseSolverUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Invalid FlareSolverr URL");
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/v1"
  ) {
    throw new Error("Invalid FlareSolverr URL");
  }
  return url;
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const PRINTABLE = /^[\x20-\x7e]{1,1024}$/u;
const COOKIE_NAME = /^[!#$%&'*+\-.^\w`|~]{1,256}$/u;
const COOKIE_VALUE = /^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]{0,4096}$/u;

function parseCookies(value: unknown): SolverCookie[] {
  if (!Array.isArray(value) || value.length > 64) throw new GatewayError("SOLVER_UNAVAILABLE");
  return value.flatMap((cookie): SolverCookie[] => {
    if (
      !object(cookie) ||
      typeof cookie.name !== "string" ||
      typeof cookie.value !== "string" ||
      typeof cookie.domain !== "string" ||
      !COOKIE_NAME.test(cookie.name) ||
      !COOKIE_VALUE.test(cookie.value)
    ) {
      return [];
    }
    // FlareSolverr relays Selenium's cookies, whose field is `expiry`; old releases used `expires`.
    const expires = [cookie.expiry, cookie.expires].find(
      (value): value is number => typeof value === "number" && value > 0,
    );
    return [
      { name: cookie.name, value: cookie.value, domain: cookie.domain.toLowerCase(), expires },
    ];
  });
}

export function createFlareSolverr(endpoint: URL): Solver {
  return async (url, waitInSeconds, signal) => {
    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: "POST",
        redirect: "error",
        signal,
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          cmd: "request.get",
          url,
          maxTimeout: SOLVER_MAX_TIMEOUT_MS,
          waitInSeconds,
        }),
      });
    } catch {
      throw new GatewayError("SOLVER_UNAVAILABLE");
    }
    let text = "";
    try {
      const reader = response.body?.getReader();
      const decoder = new TextDecoder();
      let total = 0;
      for (;;) {
        const chunk = await reader?.read();
        if (!chunk || chunk.done) break;
        total += chunk.value.byteLength;
        if (total > MAX_SOLVER_BYTES) {
          await reader?.cancel();
          throw new GatewayError("SOLVER_UNAVAILABLE");
        }
        text += decoder.decode(chunk.value, { stream: true });
      }
      text += decoder.decode();
    } catch {
      throw new GatewayError("SOLVER_UNAVAILABLE");
    }
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw new GatewayError("SOLVER_UNAVAILABLE");
    }
    if (!object(data)) throw new GatewayError("SOLVER_UNAVAILABLE");
    // FlareSolverr reports challenges it could not pass as status "error" with HTTP 500.
    if (data.status !== "ok") {
      throw new GatewayError(
        data.status === "error" ? "HUMAN_VERIFICATION_REQUIRED" : "SOLVER_UNAVAILABLE",
      );
    }
    const solution = data.solution;
    if (
      !object(solution) ||
      typeof solution.status !== "number" ||
      typeof solution.url !== "string" ||
      typeof solution.response !== "string" ||
      typeof solution.userAgent !== "string" ||
      !PRINTABLE.test(solution.userAgent)
    ) {
      throw new GatewayError("SOLVER_UNAVAILABLE");
    }
    return {
      status: solution.status,
      url: solution.url,
      userAgent: solution.userAgent,
      cookies: parseCookies(solution.cookies),
      response: solution.response,
    };
  };
}
