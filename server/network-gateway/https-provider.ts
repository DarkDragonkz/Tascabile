import { Resolver } from "node:dns/promises";
import { type IncomingMessage } from "node:http";
import { type RequestOptions, request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { setTimeout } from "node:timers/promises";

import { validateCatalog } from "./catalog.ts";
import { type GatewayConfig, MAX_BODY_BYTES } from "./config.ts";
import { GatewayError } from "./errors.ts";

const ipv4Special = new BlockList();
// Deny IANA special-purpose space, multicast and reserved addresses.
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["168.63.129.16", 32], // Azure platform virtual IP.
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.31.196.0", 24],
  ["192.52.193.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["192.175.48.0", 24],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const) {
  ipv4Special.addSubnet(network, prefix);
}
const ipv6GlobalUnicast = new BlockList();
ipv6GlobalUnicast.addSubnet("2000::", 3, "ipv6");
const ipv6Special = new BlockList();
for (const [network, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["2620:4f:8000::", 48],
  ["3fff::", 20],
] as const) {
  ipv6Special.addSubnet(network, prefix, "ipv6");
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !ipv4Special.check(address);
  return (
    family === 6 &&
    !address.includes("%") &&
    ipv6GlobalUnicast.check(address, "ipv6") &&
    !ipv6Special.check(address, "ipv6")
  );
}

export type ResolveAddresses = (hostname: string, signal: AbortSignal) => Promise<string[]>;

export const resolveAddresses: ResolveAddresses = async (hostname, signal) => {
  signal.throwIfAborted();
  const resolver = new Resolver();
  const cancel = () => resolver.cancel();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const noAnswers = (error: NodeJS.ErrnoException): [] => {
      if (error.code === "ENODATA" || error.code === "ENOTFOUND") return [];
      resolver.cancel();
      throw error;
    };
    const results = await Promise.all([
      resolver.resolve4(hostname).catch(noAnswers),
      resolver.resolve6(hostname).catch(noAnswers),
    ]);
    return results.flat();
  } finally {
    signal.removeEventListener("abort", cancel);
  }
};

export interface ProviderOptions {
  resolve?: ResolveAddresses;
  request?: typeof httpsRequest;
  signal?: AbortSignal;
  onAttempt?: () => void;
}

function parseRetryAfter(value: string | undefined): number {
  if (!value) return 30;
  const seconds = /^\d+$/u.test(value)
    ? Number(value)
    : Math.ceil((Date.parse(value) - Date.now()) / 1_000);
  if (Number.isNaN(seconds)) return 30;
  return Math.min(86_400, Math.max(1, seconds));
}

async function readCatalog(response: IncomingMessage): Promise<string> {
  if (response.headers["cf-mitigated"]?.toString().toLowerCase() === "challenge") {
    throw new GatewayError("HUMAN_VERIFICATION_REQUIRED");
  }
  const status = response.statusCode ?? 0;
  if (status === 401 || status === 403 || status === 451) throw new GatewayError("ACCESS_DENIED");
  if (status === 429) {
    throw new GatewayError(
      "UPSTREAM_RATE_LIMITED",
      false,
      parseRetryAfter(response.headers["retry-after"]),
    );
  }
  if (status >= 300 && status < 400) throw new GatewayError("UPSTREAM_REDIRECT");
  if (status !== 200) {
    if (status === 503 && response.headers["retry-after"]) {
      throw new GatewayError(
        "UPSTREAM_UNAVAILABLE",
        false,
        parseRetryAfter(response.headers["retry-after"]),
      );
    }
    throw new GatewayError("UPSTREAM_UNAVAILABLE", [502, 503, 504].includes(status));
  }

  const type = (response.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase();
  const encoding = response.headers["content-encoding"]?.trim().toLowerCase();
  const length = response.headers["content-length"];
  if (
    (type !== "application/json" && type !== "text/html") ||
    (encoding && encoding !== "identity") ||
    (length !== undefined && (!/^\d+$/u.test(length) || Number(length) > MAX_BODY_BYTES))
  ) {
    throw new GatewayError("UPSTREAM_INVALID");
  }

  let bytes = 0;
  const bodyBuffer = Buffer.allocUnsafe(length === undefined ? MAX_BODY_BYTES : Number(length));
  for await (const data of response as AsyncIterable<Buffer>) {
    if (bytes + data.length > bodyBuffer.length) throw new GatewayError("UPSTREAM_INVALID");
    data.copy(bodyBuffer, bytes);
    bytes += data.length;
  }
  let body: string;
  try {
    body = new TextDecoder("utf-8", { fatal: true }).decode(bodyBuffer.subarray(0, bytes));
  } catch {
    throw new GatewayError("UPSTREAM_INVALID");
  }
  if (type === "text/html") {
    const challengePath = /\/cdn-cgi\/challenge-platform\//iu.test(body);
    const challengeMarkup = /(?:\b_cf_chl_opt\b|\bid=["']challenge-form["'])/iu.test(body);
    throw new GatewayError(
      challengePath && challengeMarkup ? "HUMAN_VERIFICATION_REQUIRED" : "UPSTREAM_INVALID",
    );
  }
  return validateCatalog(body);
}

async function requestCatalog(
  url: URL,
  address: string,
  signal: AbortSignal,
  request: typeof httpsRequest,
): Promise<string> {
  // Keep the configured hostname for SNI and certificate validation. Do not resolve it again.
  const family = isIP(address);
  const options: RequestOptions & { autoSelectFamily: false } = {
    signal,
    method: "GET",
    agent: false,
    autoSelectFamily: false,
    family,
    lookup: (_hostname, _options, callback) => callback(null, address, family),
    minVersion: "TLSv1.2",
    rejectUnauthorized: true,
    maxHeaderSize: 8 * 1024,
    headers: {
      accept: "application/json",
      "accept-encoding": "identity",
      "user-agent": "TascabileNetworkGateway/1",
    },
  };
  return new Promise((resolve, reject) => {
    const outgoing = request(url, options, (response) => {
      void readCatalog(response).then(resolve, (error: unknown) => {
        response.destroy();
        reject(error);
      });
    });
    outgoing.once("error", reject);
    outgoing.end();
  });
}

export function createHttpsProvider(
  catalog: NonNullable<GatewayConfig["catalog"]>,
  timeoutMs: number,
  options: ProviderOptions,
): (page: number) => Promise<string> {
  const resolve = options.resolve ?? resolveAddresses;
  const request = options.request ?? httpsRequest;
  let cooldownUntil = 0;
  let cooldownCode: GatewayError["code"] = "UPSTREAM_RATE_LIMITED";
  return async (page) => {
    const signal = AbortSignal.any([
      AbortSignal.timeout(timeoutMs),
      ...(options.signal ? [options.signal] : []),
    ]);
    const url = new URL(`${catalog.origin}${catalog.pathPrefix}/${page}`);
    for (let attempt = 0; attempt < 2; attempt++) {
      const remaining = Math.ceil((cooldownUntil - performance.now()) / 1_000);
      if (remaining > 0) throw new GatewayError(cooldownCode, false, remaining);
      try {
        signal.throwIfAborted();
        options.onAttempt?.();
        const addresses = await resolve(url.hostname, signal);
        if (addresses.some((candidate) => !isPublicAddress(candidate))) {
          throw new GatewayError("ACCESS_DENIED");
        }
        const address = addresses[attempt] ?? addresses[0];
        if (!address) throw new GatewayError("UPSTREAM_UNAVAILABLE");
        return await requestCatalog(url, address, signal, request);
      } catch (error) {
        if (signal.aborted) throw new GatewayError("UPSTREAM_TIMEOUT");
        const code = (error as NodeJS.ErrnoException)?.code;
        const mapped =
          error instanceof GatewayError
            ? error
            : new GatewayError(
                "UPSTREAM_UNAVAILABLE",
                [
                  "ECONNRESET",
                  "ECONNREFUSED",
                  "EAI_AGAIN",
                  "ETIMEDOUT",
                  "EHOSTUNREACH",
                  "ENETUNREACH",
                ].includes(code ?? ""),
              );
        if (mapped.retryAfter !== undefined) {
          const until = performance.now() + mapped.retryAfter * 1_000;
          if (until > cooldownUntil) {
            cooldownUntil = until;
            cooldownCode = mapped.code;
          }
        }
        if (attempt === 1 || !mapped.retryable) throw mapped;
      }
      try {
        await setTimeout(120, undefined, { signal });
      } catch {
        throw new GatewayError("UPSTREAM_TIMEOUT");
      }
    }
    throw new GatewayError("UPSTREAM_UNAVAILABLE");
  };
}
