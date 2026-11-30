import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import { type RequestOptions, request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

import { GatewayError } from "./errors.ts";
import { isPublicAddress, resolveAddresses, type ResolveAddresses } from "./https-provider.ts";

export interface UpstreamResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

export interface UpstreamTransport {
  resolve?: ResolveAddresses;
  request?: typeof httpsRequest;
}

export interface UpstreamInit {
  method: string;
  headers: Record<string, string>;
  body?: string | null;
  maxBytes: number;
  signal: AbortSignal;
}

const TRANSIENT = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
]);

function decoderFor(encoding: string) {
  if (encoding === "gzip" || encoding === "x-gzip") return createGunzip();
  if (encoding === "deflate") return createInflate();
  if (encoding === "br") return createBrotliDecompress();
  return undefined;
}

async function readBody(response: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const encoding = (response.headers["content-encoding"] ?? "identity").trim().toLowerCase();
  const length = response.headers["content-length"];
  if (
    length !== undefined &&
    (!/^\d+$/u.test(length) || (encoding === "identity" && Number(length) > maxBytes))
  ) {
    throw new GatewayError(/^\d+$/u.test(length) ? "UPSTREAM_TOO_LARGE" : "UPSTREAM_INVALID");
  }
  let stream: AsyncIterable<Buffer> = response;
  if (encoding !== "identity") {
    const decoder = decoderFor(encoding);
    if (!decoder) throw new GatewayError("UPSTREAM_INVALID");
    response.once("error", (error) => decoder.destroy(error));
    stream = response.pipe(decoder);
  }
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of stream) {
      total += chunk.length;
      if (total > maxBytes) throw new GatewayError("UPSTREAM_TOO_LARGE");
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof GatewayError) throw error;
    if ((error as NodeJS.ErrnoException)?.code?.startsWith("Z_")) {
      throw new GatewayError("UPSTREAM_INVALID");
    }
    throw error;
  }
  return Buffer.concat(chunks, total);
}

/**
 * One HTTPS exchange with a public host: resolve, refuse private and special addresses,
 * connect to the verified address and validate the certificate for the hostname.
 * Redirects are returned to the caller, never followed here.
 */
export async function pinnedRequest(
  url: URL,
  init: UpstreamInit,
  transport: UpstreamTransport = {},
): Promise<UpstreamResponse> {
  const resolve = transport.resolve ?? resolveAddresses;
  const request = transport.request ?? httpsRequest;
  const { signal } = init;
  try {
    signal.throwIfAborted();
    if (url.protocol !== "https:") throw new GatewayError("ACCESS_DENIED");
    const addresses = await resolve(url.hostname, signal);
    if (addresses.length === 0) throw new GatewayError("UPSTREAM_UNAVAILABLE", true);
    if (addresses.some((candidate) => !isPublicAddress(candidate))) {
      throw new GatewayError("ACCESS_DENIED");
    }
    const address = addresses[0]!;
    const family = isIP(address);
    const body = init.body ?? undefined;
    const options: RequestOptions & { autoSelectFamily: false } = {
      signal,
      method: init.method,
      agent: false,
      autoSelectFamily: false,
      family,
      lookup: (_hostname, _options, callback) => callback(null, address, family),
      minVersion: "TLSv1.2",
      rejectUnauthorized: true,
      maxHeaderSize: 16 * 1024,
      headers: {
        ...init.headers,
        "accept-encoding": "gzip, deflate, br",
        ...(body === undefined ? {} : { "content-length": String(Buffer.byteLength(body)) }),
      },
    };
    return await new Promise<UpstreamResponse>((resolvePromise, reject) => {
      const outgoing = request(url, options, (response) => {
        readBody(response, init.maxBytes).then(
          (data) =>
            resolvePromise({
              status: response.statusCode ?? 0,
              headers: response.headers,
              body: data,
            }),
          (error: unknown) => {
            response.destroy();
            reject(error);
          },
        );
      });
      outgoing.once("error", reject);
      outgoing.end(body);
    });
  } catch (error) {
    if (signal.aborted) throw new GatewayError("UPSTREAM_TIMEOUT");
    if (error instanceof GatewayError) throw error;
    const code = (error as NodeJS.ErrnoException)?.code ?? "";
    throw new GatewayError("UPSTREAM_UNAVAILABLE", TRANSIENT.has(code));
  }
}
