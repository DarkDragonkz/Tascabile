import { readFileSync } from "node:fs";
import { isIP } from "node:net";

import { parseSolverUrl } from "./solver.ts";
import { parseSourceList } from "./sources.ts";

export const MAX_PAGE = 20;
export const MAX_BODY_BYTES = 256 * 1024;
export const TOKEN_PATTERN = /^[\da-f]{64}$/iu;

export interface GatewayConfig {
  host: string;
  port: number;
  timeoutMs: number;
  token: string;
  catalog?: { origin: string; pathPrefix: string };
  /** Sources from the server registry that clients may fetch through /v1/sources. */
  sources: string[];
  /** FlareSolverr endpoint; undefined disables session renewal. */
  solver?: URL;
  /** Budget of one ordinary source request, redirects included. */
  fetchTimeoutMs: number;
}

function integer(value: string | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  if (!/^\d{1,5}$/u.test(value) || Number(value) < min || Number(value) > max) {
    throw new Error("Invalid numeric gateway configuration");
  }
  return Number(value);
}

function readToken(env: NodeJS.ProcessEnv): string {
  if (env.GATEWAY_TOKEN !== undefined && env.GATEWAY_TOKEN_FILE !== undefined) {
    throw new Error("Use one gateway token source");
  }
  let token: string | undefined;
  try {
    token = env.GATEWAY_TOKEN_FILE
      ? readFileSync(env.GATEWAY_TOKEN_FILE, "utf8").replace(/\r?\n$/u, "")
      : env.GATEWAY_TOKEN;
  } catch {
    throw new Error("Gateway token file unavailable");
  }
  if (!token || !TOKEN_PATTERN.test(token)) throw new Error("Invalid gateway token");
  return token;
}

export function parseCatalogTemplate(template: string): NonNullable<GatewayConfig["catalog"]> {
  // A static ASCII origin and path, with one decimal page at the final segment.
  const match = /^https:\/\/([a-z\d.-]+)((?:\/[\w-]+)+)\/\{page\}$/u.exec(template);
  const hostname = match?.[1];
  const path = match?.[2];
  if (
    !hostname ||
    !path ||
    hostname.length > 253 ||
    path.length > 512 ||
    !/\.[a-z][a-z\d-]*$/u.test(hostname) ||
    hostname.split(".").some((label) => !/^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/u.test(label)) ||
    /(?:^|\.)(?:localhost|local|internal|invalid|test|onion)$/u.test(hostname) ||
    hostname.endsWith(".home.arpa")
  ) {
    throw new Error("Invalid gateway catalog template");
  }
  return { origin: `https://${hostname}`, pathPrefix: path };
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const host = env.GATEWAY_HOST ?? "127.0.0.1";
  if (!isIP(host)) throw new Error("Invalid gateway listen address");
  return {
    host,
    port: integer(env.GATEWAY_PORT, 8787, 1, 65_535),
    timeoutMs: integer(env.GATEWAY_TIMEOUT_MS, 3_000, 250, 10_000),
    token: readToken(env),
    catalog: env.GATEWAY_CATALOG_URL ? parseCatalogTemplate(env.GATEWAY_CATALOG_URL) : undefined,
    sources: parseSourceList(env.GATEWAY_SOURCES),
    solver: env.GATEWAY_FLARESOLVERR_URL ? parseSolverUrl(env.GATEWAY_FLARESOLVERR_URL) : undefined,
    fetchTimeoutMs: integer(env.GATEWAY_FETCH_TIMEOUT_MS, 10_000, 1_000, 30_000),
  };
}
