import { GatewayError } from "./errors.ts";

const COVER_PREFIX = "https://www.juinjutsureader.ovh/content/comics/";
const RASTER_EXTENSION = /\.(?:jpe?g|png|webp|gif)$/iu;
const COVER_SEGMENT = /^[A-Za-z\d_-][A-Za-z\d._-]*$/u;
const OPTIONAL_TEXT_FIELDS = ["author", "artist", "description", "adult", "created"] as const;

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cleanCover(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2_048) return undefined;
  const url = value.replace(/^http:\/\//u, "https://");
  const path = url.slice(COVER_PREFIX.length);
  if (
    !url.startsWith(COVER_PREFIX) ||
    !RASTER_EXTENSION.test(path) ||
    !path.split("/").every((segment) => COVER_SEGMENT.test(segment))
  ) {
    return undefined;
  }
  return url;
}

export function validateCatalog(body: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new GatewayError("UPSTREAM_INVALID");
  }
  if (
    !object(parsed) ||
    "error" in parsed ||
    !Array.isArray(parsed.comics) ||
    parsed.comics.length > 30
  ) {
    throw new GatewayError("UPSTREAM_INVALID");
  }
  const stubs = new Set<string>();
  const comics = (parsed.comics as unknown[]).map((comic) => {
    if (
      !object(comic) ||
      typeof comic.id !== "number" ||
      !Number.isSafeInteger(comic.id) ||
      comic.id < 1 ||
      typeof comic.name !== "string" ||
      !comic.name.trim() ||
      comic.name.length > 512 ||
      typeof comic.stub !== "string" ||
      !/^[\p{L}\p{N}][\p{L}\p{N}\p{M}_-]{0,127}$/u.test(comic.stub) ||
      stubs.has(comic.stub)
    ) {
      throw new GatewayError("UPSTREAM_INVALID");
    }
    stubs.add(comic.stub);
    const result: Record<string, string | number | undefined> = {
      id: comic.id,
      name: comic.name,
      stub: comic.stub,
      thumb_url: cleanCover(comic.thumb_url),
      fullsized_thumb_url: cleanCover(comic.fullsized_thumb_url),
    };
    for (const key of OPTIONAL_TEXT_FIELDS) {
      const value = comic[key];
      if (value === undefined) continue;
      if (
        typeof value !== "string" ||
        value.length > (key === "description" ? 12_000 : 512) ||
        (key === "adult" && value !== "0" && value !== "1")
      ) {
        throw new GatewayError("UPSTREAM_INVALID");
      }
      result[key] = value;
    }
    // Juin Jutsu decodes decimal entities while parsing name and synopsis.
    for (const value of [comic.name, result.description]) {
      if (typeof value !== "string") continue;
      for (const [, code] of value.matchAll(/&#(\d+);/gu)) {
        if (Number(code) > 0x10ffff) throw new GatewayError("UPSTREAM_INVALID");
      }
    }
    return result;
  });
  return JSON.stringify({ comics });
}
