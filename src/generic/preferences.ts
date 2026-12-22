/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 Inkdex */
/* Modifications Copyright © 2026 DarkDragonkz */

import { ContentRating } from "@paperback/types";

/** Genres hidden by "Nascondi contenuti 18+", as the site's own slugs. */
const ADULT_GENRES = ["adulti", "doujinshi", "hentai", "lolicon", "shotacon", "smut"];
const MATURE_GENRE = "maturo";

export const HOME_CACHE_SECONDS = 120;
export const ARCHIVE_CACHE_SECONDS = 120;
export const MANGA_CACHE_SECONDS = 120;
export const READER_CACHE_SECONDS = 300;

/** "Slice of Life" → "slice-of-life", the form used by the site's links and filters. */
export function normalizeFilterValue(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/gu, "")
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
}

function listSetting(key: string): string[] {
  return (Application.getState(key) as string[] | undefined) ?? [];
}

export function hideAdultContent(): boolean {
  return (Application.getState("hide_migrated_adult_content") as boolean | undefined) ?? true;
}

/** Every genre the user does not want to see, for the site's own `exclude` filter. */
export function hiddenGenres(): string[] {
  return [...new Set([...listSetting("hide_tags"), ...(hideAdultContent() ? ADULT_GENRES : [])])];
}

export function isGenreHidden(genre: string): boolean {
  return hiddenGenres().includes(genre);
}

export function hiddenTypes(): string[] {
  return listSetting("hide_type");
}

export function isTypeHidden(type: string): boolean {
  // The site calls the same type "Vietnamita" and `vietnamese`.
  const id = normalizeFilterValue(type).replace("vietnamita", "vietnamese");
  return hiddenTypes().includes(id);
}

/** Rating of a series from its genres; undefined when the user's settings hide it. */
export function visibleRating(genres: string[], type: string): ContentRating | undefined {
  if (genres.some(isGenreHidden) || isTypeHidden(type)) return undefined;
  return ratingOf(genres);
}

export function ratingOf(genres: string[]): ContentRating {
  if (genres.some((genre) => ADULT_GENRES.includes(genre))) return ContentRating.ADULT;
  return genres.includes(MATURE_GENRE) ? ContentRating.MATURE : ContentRating.EVERYONE;
}

export function getFavoriteGenres(): string[] {
  return listSetting("fav_tags_new");
}

export function getDefaultType(): string | undefined {
  return listSetting("def_type")[0];
}

/** Order visible discovery tabs without mutating cached filters or changing their IDs. */
export function orderExploreFilters<T extends { id: string; value: string }>(
  items: T[],
  preferred: string[],
): T[] {
  const priority = preferred.map(normalizeFilterValue);
  const rank = (item: T): number => {
    const index = priority.indexOf(normalizeFilterValue(item.value));
    return index < 0 ? priority.length : index;
  };
  return [...items].sort((a, b) => rank(a) - rank(b) || a.value.localeCompare(b.value, "it"));
}
