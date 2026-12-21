import { type ChildProcess, spawn } from "node:child_process";
import type { IncomingHttpHeaders } from "node:http";
import { isIP } from "node:net";

import { GatewayError } from "./errors.ts";
import { isPublicAddress, resolveAddresses, type ResolveAddresses } from "./https-provider.ts";

export interface SourceResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
  /** Negotiated HTTP version, e.g. "2" or "1.1". */
  httpVersion: string;
}

export interface SourceInit {
  method: string;
  headers: Record<string, string>;
  body?: string | null;
  maxBytes: number;
  signal: AbortSignal;
  /** Budget left for this exchange, in milliseconds. */
  timeoutMs: number;
}

/** One HTTPS exchange with a source host. Redirects are returned, never followed. */
export type SourceFetch = (url: URL, init: SourceInit) => Promise<SourceResponse>;

export interface CurlOptions {
  resolve?: ResolveAddresses;
  /** Executable; defaults to the image's curl. */
  command?: string;
  /** Arguments placed before curl's own (tests run a script through Node). */
  prefixArgs?: readonly string[];
  /** Environment of the child; empty by default, so no proxy or curlrc is inherited. */
  env?: NodeJS.ProcessEnv;
  onSpawn?: (child: ChildProcess) => void;
}

export const DEFAULT_CURL = "/usr/bin/curl";
// Response headers on top of the body limit.
const MAX_HEADER_BYTES = 64 * 1024;
const MAX_STDERR_BYTES = 4 * 1024;

const EXIT_CODES: Record<number, GatewayError["code"]> = {
  28: "UPSTREAM_TIMEOUT",
  63: "UPSTREAM_TOO_LARGE",
};

/** A value for curl's config syntax: double quotes with \\ \" \t \n \r escaped. */
export function configString(value: string): string {
  return `"${value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\t", "\\t")
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")}"`;
}

const HEADER_NAME = /^[!#$%&'*+\-.^\w`|~]{1,64}$/u;
const HEADER_VALUE = /^[\x20-\x7e\x80-￿]{0,8192}$/u;

/** Everything that may be secret (URL, cookies, User-Agent, headers, body) goes via stdin. */
export function curlConfig(url: URL, init: SourceInit): string {
  const lines = [`url = ${configString(url.href)}`];
  if (init.method !== "GET") lines.push(`request = ${configString(init.method)}`);
  for (const [name, value] of Object.entries(init.headers)) {
    if (!HEADER_NAME.test(name) || !HEADER_VALUE.test(value)) {
      throw new GatewayError("INVALID_REQUEST");
    }
    // curl sets these itself (--compressed, --data-raw).
    if (["accept-encoding", "content-length", "host"].includes(name.toLowerCase())) continue;
    lines.push(`header = ${configString(`${name}: ${value}`)}`);
  }
  if (init.body !== undefined && init.body !== null) {
    lines.push(`data-raw = ${configString(init.body)}`);
  }
  return `${lines.join("\n")}\n`;
}

export function curlArgs(url: URL, address: string, init: SourceInit): string[] {
  const seconds = Math.max(1, init.timeoutMs / 1_000);
  const pinned = isIP(address) === 6 ? `[${address}]` : address;
  return [
    // --disable must be first: ignore any curlrc.
    "--disable",
    "--config",
    "-",
    // Brackets in a source path are literal, not a range of URLs to fetch.
    "--globoff",
    "--no-netrc",
    "--noproxy",
    "*",
    "--proto",
    "=https",
    "--http2",
    "--tlsv1.2",
    "--compressed",
    "--max-filesize",
    String(init.maxBytes),
    "--connect-timeout",
    String(Math.min(5, seconds).toFixed(1)),
    "--max-time",
    seconds.toFixed(1),
    "--silent",
    "--show-error",
    "--include",
    "--resolve",
    `${url.hostname}:443:${pinned}`,
  ];
}

/** Splits `--include` output: skips 1xx blocks, returns the final status, headers and body. */
export function parseCurlOutput(output: Buffer): Omit<SourceResponse, "body"> & { body: Buffer } {
  let offset = 0;
  for (;;) {
    const crlf = output.indexOf("\r\n\r\n", offset);
    const lf = output.indexOf("\n\n", offset);
    const end = crlf >= 0 && (lf < 0 || crlf < lf) ? crlf : lf;
    if (end < 0) throw new GatewayError("UPSTREAM_INVALID");
    const block = output.subarray(offset, end).toString("latin1");
    const bodyStart = end + (end === crlf ? 4 : 2);
    const [statusLine = "", ...lines] = block.split(/\r?\n/u);
    const match = /^HTTP\/(\d(?:\.\d)?) (\d{3})/u.exec(statusLine);
    if (!match) throw new GatewayError("UPSTREAM_INVALID");
    const status = Number(match[2]);
    if (status >= 100 && status < 200) {
      offset = bodyStart;
      continue;
    }
    const headers: IncomingHttpHeaders = {};
    const cookies: string[] = [];
    for (const line of lines) {
      const colon = line.indexOf(":");
      if (colon <= 0) continue;
      const name = line.slice(0, colon).trim().toLowerCase();
      const value = line.slice(colon + 1).trim();
      if (name === "set-cookie") cookies.push(value);
      else
        headers[name] = headers[name] === undefined ? value : `${String(headers[name])}, ${value}`;
    }
    if (cookies.length) headers["set-cookie"] = cookies;
    return { status, headers, body: output.subarray(bodyStart), httpVersion: match[1]! };
  }
}

function run(
  options: CurlOptions,
  args: string[],
  config: string,
  init: SourceInit,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (init.signal.aborted) return reject(new GatewayError("UPSTREAM_TIMEOUT"));
    let child: ChildProcess;
    try {
      child = spawn(options.command ?? DEFAULT_CURL, [...(options.prefixArgs ?? []), ...args], {
        shell: false,
        env: options.env ?? {},
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch {
      return reject(new GatewayError("UPSTREAM_UNAVAILABLE"));
    }
    options.onSpawn?.(child);
    let settled = false;
    const finish = (error: GatewayError | undefined, value?: Buffer) => {
      if (settled) return;
      settled = true;
      init.signal.removeEventListener("abort", onAbort);
      if (error) {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        reject(error);
      } else {
        resolve(value!);
      }
    };
    const onAbort = () => finish(new GatewayError("UPSTREAM_TIMEOUT"));
    init.signal.addEventListener("abort", onAbort, { once: true });

    const chunks: Buffer[] = [];
    let total = 0;
    const limit = init.maxBytes + MAX_HEADER_BYTES;
    child.stdout!.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > limit) return finish(new GatewayError("UPSTREAM_TOO_LARGE"));
      chunks.push(chunk);
    });
    // Read and dropped: it can contain the URL. Only the exit code is used.
    let errorBytes = 0;
    child.stderr!.on("data", (chunk: Buffer) => {
      errorBytes = Math.min(MAX_STDERR_BYTES, errorBytes + chunk.length);
    });
    child.stdin!.on("error", () => {});
    child.once("error", () => finish(new GatewayError("UPSTREAM_UNAVAILABLE")));
    child.once("close", (code) => {
      if (code === 0) return finish(undefined, Buffer.concat(chunks, total));
      finish(
        new GatewayError(
          EXIT_CODES[code ?? -1] ?? "UPSTREAM_UNAVAILABLE",
          [6, 7].includes(code ?? -1),
        ),
      );
    });
    child.stdin!.end(config);
  });
}

/**
 * Source pages through the image's curl: Cloudflare accepts its TLS fingerprint where it
 * refuses Node's. DNS and the public-address check stay in Node; curl connects only to the
 * verified address (--resolve) while SNI and certificate validation keep the hostname.
 */
export function createCurlTransport(options: CurlOptions = {}): SourceFetch {
  const resolve = options.resolve ?? resolveAddresses;
  return async (url, init) => {
    try {
      init.signal.throwIfAborted();
      if (url.protocol !== "https:" || url.port !== "") throw new GatewayError("ACCESS_DENIED");
      const addresses = await resolve(url.hostname, init.signal);
      if (addresses.length === 0) throw new GatewayError("UPSTREAM_UNAVAILABLE", true);
      if (addresses.some((candidate) => !isPublicAddress(candidate))) {
        throw new GatewayError("ACCESS_DENIED");
      }
      const output = await run(
        options,
        curlArgs(url, addresses[0]!, init),
        curlConfig(url, init),
        init,
      );
      const response = parseCurlOutput(output);
      if (response.body.length > init.maxBytes) throw new GatewayError("UPSTREAM_TOO_LARGE");
      return response;
    } catch (error) {
      if (error instanceof GatewayError) throw error;
      if (init.signal.aborted) throw new GatewayError("UPSTREAM_TIMEOUT");
      throw new GatewayError("UPSTREAM_UNAVAILABLE");
    }
  };
}

/** "curl 8.14.1 OpenSSL/3.5.9" from `curl --version`; throws when curl is missing. */
export async function curlVersion(options: CurlOptions = {}): Promise<string> {
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(
      options.command ?? DEFAULT_CURL,
      [...(options.prefixArgs ?? []), "--disable", "--version"],
      {
        shell: false,
        env: options.env ?? {},
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      },
    );
    let text = "";
    child.stdout.on("data", (chunk: Buffer) => {
      if (text.length < 4_096) text += chunk.toString("utf8");
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
    child.once("error", () => {
      clearTimeout(timer);
      reject(new Error("curl unavailable"));
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(text);
      else reject(new Error("curl unavailable"));
    });
  });
  const firstLine = output.split("\n", 1)[0] ?? "";
  const curl = /^curl (\S+)/u.exec(firstLine)?.[1];
  const tls =
    /\b((?:OpenSSL|LibreSSL|BoringSSL|GnuTLS|wolfSSL|mbedTLS|rustls|Schannel|SecureTransport)[^\s]*)/u.exec(
      firstLine,
    )?.[1];
  if (!curl) throw new Error("curl unavailable");
  return tls ? `curl ${curl} ${tls}` : `curl ${curl}`;
}
