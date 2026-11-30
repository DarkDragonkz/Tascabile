import type { SourceDefinition } from "./sources.ts";

export interface InspectedResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

export type ChallengeKind = "cloudflare" | "guard";

// Interstitials are small; full pages of the supported sources are far larger.
const MAX_INTERSTITIAL_CHARS = 64 * 1024;

function header(response: InspectedResponse, name: string): string {
  const value = response.headers[name];
  return (Array.isArray(value) ? value.join(",") : (value ?? "")).toLowerCase();
}

function isHtml(response: InspectedResponse): boolean {
  const type = header(response, "content-type");
  return type === "" || type.includes("text/html");
}

/** Cloudflare "Just a moment" page, challenge platform script or managed challenge form. */
export function isCloudflareChallenge(response: InspectedResponse): boolean {
  if (header(response, "cf-mitigated") === "challenge") return true;
  if (![403, 429, 503].includes(response.status)) return false;
  const fromCloudflare =
    header(response, "server").includes("cloudflare") || header(response, "cf-ray") !== "";
  return (
    fromCloudflare &&
    /<title>\s*Just a moment|\/cdn-cgi\/challenge-platform\/|\b_cf_chl_opt\b|id=["']challenge-form["']/iu.test(
      response.body,
    )
  );
}

/**
 * Anti-bot interstitial of the site itself (DLE guard and proof-of-work): a configured marker,
 * or a small HTML document without a title whose only text asks to enable JavaScript.
 */
export function isGuardPage(source: SourceDefinition, response: InspectedResponse): boolean {
  if (!isHtml(response) || response.body.length > MAX_INTERSTITIAL_CHARS) return false;
  const { body } = response;
  if (source.challengeMarkers.some((marker) => body.includes(marker))) return true;
  const noscript = /<noscript\b[^>]*>([\s\S]*?)<\/noscript>/iu.exec(body)?.[1] ?? "";
  return !/<title\b[^>]*>[^<]*\S[^<]*<\/title>/iu.test(body) && /javascript/iu.test(noscript);
}

export function detectChallenge(
  source: SourceDefinition,
  response: InspectedResponse,
  finalUrl?: URL,
): ChallengeKind | undefined {
  if (isCloudflareChallenge(response)) return "cloudflare";
  if (
    finalUrl &&
    source.challengePaths.some(
      (path) => finalUrl.pathname === path || finalUrl.pathname.startsWith(`${path}/`),
    )
  ) {
    return "guard";
  }
  return isGuardPage(source, response) ? "guard" : undefined;
}

/** A warm-up page is usable only when it is the real site, not an interstitial. */
export function isRealPage(source: SourceDefinition, response: InspectedResponse): boolean {
  return (
    response.status === 200 &&
    source.validPage.test(response.body) &&
    detectChallenge(source, response) === undefined
  );
}
