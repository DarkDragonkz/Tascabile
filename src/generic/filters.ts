/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 Inkdex */
/* Modifications Copyright © 2026 DarkDragonkz */

import type { OptionItem } from "./models";
import { PageFormatError, parseFilterOptions } from "./parsers";

// Saved keys of earlier versions, kept so that existing lists stay valid.
const STATE_KEYS = [".genres", ".type", ".status", ".sort", ".year"];
const FIELD_NAMES = ["genre", "type", "status", "sort", "year"];
/** New key: lists saved from the old site are refreshed once, for the new sort orders. */
const LAST_FETCH_KEY = "last-filter-fetch-2";
const WEEK_SECONDS = 604_800;

function isOptionList(value: unknown): value is OptionItem[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item: unknown) =>
        typeof item === "object" &&
        item !== null &&
        "id" in item &&
        typeof item.id === "string" &&
        "value" in item &&
        typeof item.value === "string",
    )
  );
}

/** A saved list, empty when missing or corrupted. */
function savedOptions(key: string): OptionItem[] {
  try {
    const value: unknown = JSON.parse(String(Application.getState(key)));
    return isOptionList(value) ? value : [];
  } catch {
    return [];
  }
}

/** The site's own search options, saved for a week. */
export class SearchFilters {
  genres: OptionItem[] = [];
  types: OptionItem[] = [];
  statuses: OptionItem[] = [];
  sorts: OptionItem[] = [];
  years: OptionItem[] = [];

  /**
   * Loads the filters saved in the last week, or the site's current ones. When the site
   * fails, older saved filters are used; the error is thrown only without any, or with
   * `force` ("Aggiorna filtri adesso" has to report it).
   */
  async load(fetchArchive: () => Promise<string>, force = false): Promise<void> {
    const now = Date.now() / 1000;
    const recent = Number(Application.getState(LAST_FETCH_KEY) ?? 0) + WEEK_SECONDS > now;
    const saved = STATE_KEYS.map(savedOptions);
    if (recent && !force && saved.every((list) => list.length > 0)) return this.apply(saved);

    let fetched: OptionItem[][];
    try {
      fetched = parseFilterOptions(await fetchArchive(), FIELD_NAMES);
      if (fetched.every((list) => list.length === 0)) {
        throw new PageFormatError("elenco dei filtri non riconosciuto");
      }
    } catch (error) {
      if (force || saved.every((list) => list.length === 0)) throw error;
      return this.apply(saved);
    }

    // A list missing from the page keeps its saved values and is asked again next time.
    this.apply(fetched.map((list, index) => (list.length > 0 ? list : (saved[index] ?? []))));
    fetched.forEach((list, index) => {
      if (list.length > 0) Application.setState(JSON.stringify(list), STATE_KEYS[index]!);
    });
    if (fetched.every((list) => list.length > 0)) {
      Application.setState(String(now), LAST_FETCH_KEY);
    }
  }

  /** Type IDs known so far, also before `load`: used to leave some types out of a search. */
  typeIds(): string[] {
    return (this.types.length > 0 ? this.types : savedOptions(".type")).map((type) => type.id);
  }

  /** Lists in the order of `STATE_KEYS`. */
  private apply([genres = [], types = [], statuses = [], sorts = [], years = []]: OptionItem[][]) {
    Object.assign(this, { genres, types, statuses, sorts, years });
  }
}

export const filters = new SearchFilters();
