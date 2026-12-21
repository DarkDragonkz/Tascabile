/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 Inkdex */

import { ContentRating, type Tag } from "@paperback/types";
import * as cheerio from "cheerio";

import type { MangaWorldGeneric } from "./main";
import type {
  ChapterList,
  Genre,
  GlobalData,
  JSONConfig,
  JsonData,
  MangaPageData,
  OptionItem,
  Pages,
  RawEntry,
  SearchInfo,
  SearchResults,
  TrendingChaptersData,
  WindowEntry,
} from "./models";

export class Tags {
  tagRatingMap: Record<string, ContentRating> = {
    ADULTI: ContentRating.ADULT,
    MATURO: ContentRating.MATURE,
  };

  public excludedTags = (tags: string[], excluded: string[]): boolean => {
    return tags.some((tag) => excluded.includes(tag));
  };

  public blacklistedTags = (tags: string[]): boolean => {
    const blacklistedSettings = (Application.getState("hide_tags") as string[] | undefined) ?? [];
    return tags.some((tag) => blacklistedSettings.includes(tag));
  };

  getRating(tags: string[]): ContentRating {
    for (const tag of tags) {
      const matchedRating = this.tagRatingMap[tag.toUpperCase()] ?? undefined;
      if (matchedRating) return matchedRating;
    }
    return ContentRating.EVERYONE;
  }
}

export class Type {
  public excludedTypes = (type: string, excluded: string[]): boolean => {
    return excluded.includes(type.toLowerCase());
  };

  public blacklistedType = (type: string): boolean => {
    const blacklistedSettings = (Application.getState("hide_type") as string[] | undefined) ?? [];
    return blacklistedSettings.includes(type.toLowerCase());
  };
}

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

const FILTER_KEYS = [".genres", ".type", ".status", ".sort", ".year"];

/** A saved list, empty when missing or corrupted. */
function savedOptions(key: string): OptionItem[] {
  try {
    const value: unknown = JSON.parse(String(Application.getState(key)));
    return isOptionList(value) ? value : [];
  } catch {
    return [];
  }
}

export class FilterPreferences {
  private yearFilter: OptionItem[] = [];
  private genreFilter: OptionItem[] = [];
  private mangaTypeFilter: OptionItem[] = [];
  private orderFilter: OptionItem[] = [];
  private statusFilter: OptionItem[] = [];

  public getMangaTypeFilter(): OptionItem[] {
    return this.mangaTypeFilter;
  }

  public getOrderFilter(): OptionItem[] {
    return this.orderFilter;
  }

  public getStatusFilter(): OptionItem[] {
    return this.statusFilter;
  }

  public getGenreFilter(): OptionItem[] {
    return this.genreFilter;
  }

  public getYearFilter(): OptionItem[] {
    return this.yearFilter;
  }

  /**
   * Loads the filters saved in the last week, or the site's current ones. When the site
   * fails, older saved filters are used; the error is thrown only without any, or with
   * `force` ("Aggiorna filtri adesso" has to report it).
   */
  async populateFilter(source: MangaWorldGeneric, force = false): Promise<void> {
    const lastFilterFetch = Number(Application.getState("last-filter-fetch") ?? 0);
    const recent = lastFilterFetch + 604800 > new Date().valueOf() / 1000;
    const saved = FILTER_KEYS.map(savedOptions);
    if (recent && !force && saved.every((list) => list.length > 0)) return this.apply(saved);

    let fetched: OptionItem[][];
    try {
      fetched = this.parseFilterPage(await source.requestManager.parseFilters(source));
      if (fetched.every((list) => list.length === 0)) {
        throw new Error("MangaWorld: elenco dei filtri non riconosciuto.");
      }
    } catch (error) {
      if (force || saved.every((list) => list.length === 0)) throw error;
      return this.apply(saved);
    }

    // A list missing from the page keeps its saved values and is asked again next time.
    this.apply(fetched.map((list, index) => (list.length > 0 ? list : (saved[index] ?? []))));
    fetched.forEach((list, index) => {
      if (list.length > 0) Application.setState(JSON.stringify(list), FILTER_KEYS[index]!);
    });
    if (fetched.every((list) => list.length > 0)) {
      Application.setState(String(new Date().valueOf() / 1000), "last-filter-fetch");
    }
  }

  /** Lists in the order of `FILTER_KEYS`. */
  private apply([genres = [], type = [], status = [], sort = [], year = []]: OptionItem[][]): void {
    this.genreFilter = genres;
    this.mangaTypeFilter = type;
    this.statusFilter = status;
    this.orderFilter = sort;
    this.yearFilter = year;
  }

  private parseFilterPage(html: string): OptionItem[][] {
    const { genres, year } = this.extractOptionJSON(jsonParser.getWindowEntry(html));
    const $ = cheerio.load(html);
    return [
      genres,
      this.extractOptions($, ".type"),
      this.extractOptions($, ".status"),
      this.extractOptions($, ".sort"),
      year,
    ];
  }

  extractOptions($: cheerio.CheerioAPI, filterSelector: string): OptionItem[] {
    const options = $(`${filterSelector} select.filter-select option`);
    const result: OptionItem[] = [];

    options.each((_, element) => {
      const id = $(element).attr("data-name");
      const label = $(element).text().trim();
      if (id && label) result.push({ id, value: label });
    });

    return result;
  }

  extractOptionJSON(windowEntry: WindowEntry[]): { genres: OptionItem[]; year: OptionItem[] } {
    const global = windowEntry.find((entry) => entry.kind === "global");
    const search = windowEntry.find((entry) => entry.kind === "search");
    return {
      genres: this.mapGenresToOptionItem(global?.data.globalData.genres),
      year: this.mapStringToOptionItem(search?.data.years ?? []),
    };
  }

  mapGenresToOptionItem(genres?: Genre[] | null): OptionItem[] {
    if (!genres) return [];
    return genres.map((genre) => ({ id: genre.slug, value: genre.name }));
  }

  mapStringToOptionItem(tags: (string | number)[]): OptionItem[] {
    return tags.map((tag) => {
      const value = String(tag);
      return { id: value, value };
    });
  }
}

export class JsonParser {
  isMangaData(data: object): data is MangaPageData {
    return "manga" in data;
  }

  isGlobalData(data: object): data is { globalData: GlobalData } {
    return "globalData" in data;
  }

  isMangaChapterData(data: object): data is ChapterList {
    return "CDN_URL" in data;
  }

  isTrendingData(data: object): data is TrendingChaptersData {
    return "mostViewedChapters" in data;
  }

  isSearchData(data: object): data is SearchResults {
    return "selected" in data;
  }

  isSearchInfoData(data: object): data is SearchInfo {
    return "totalPages" in data;
  }

  convertEntries(w: (RawEntry | WindowEntry)[]): WindowEntry[] {
    return w.map((entry): WindowEntry => {
      if (!Array.isArray(entry)) return entry;

      const [key, index, data, meta] = entry;
      if (typeof data === "object" && data !== null) {
        if (this.isMangaData(data)) return { kind: "manga", key, index, data, meta };
        if (this.isGlobalData(data)) return { kind: "global", key, index, data, meta };
        if (this.isTrendingData(data)) return { kind: "trending", key, index, data, meta };
        if (this.isMangaChapterData(data)) return { kind: "chapter", key, index, data, meta };
        if (this.isSearchData(data)) return { kind: "search", key, index, data, meta };
        if (this.isSearchInfoData(data)) return { kind: "searchInfo", key, index, data, meta };
      }
      return {
        kind: "config",
        key,
        index,
        data: data as JSONConfig,
        meta,
      };
    });
  }

  getWindowEntry(html: string): WindowEntry[] {
    const regex =
      /<script[^>]*>\s*[^<]*?\$MC\s*=\s*\(window\.\$MC\|\|\[\]\)\.concat\(([\s\S]*?)\)\s*<\/script>/i;

    const match = html.match(regex);

    if (!match?.[1]) {
      throw new Error("MangaWorld: dati JSON non trovati nella pagina.");
    }
    const jsonText = match[1].trim();
    const json = JSON.parse(jsonText) as JsonData;
    return this.convertEntries(json.o.w);
  }

  mapGenresToTags(genres: Genre[]): Tag[] {
    return genres.map((genre) => ({
      id: genre.slug,
      title: genre.name,
    }));
  }

  findChapterData(page: Pages, chapterId: string) {
    // Series with only loose chapters omit `volumes`, and vice versa.
    for (const volume of page.volumes ?? []) {
      const chapter = volume.chapters.find((candidate) => candidate.id === chapterId);
      if (chapter) {
        return {
          chapterURL: `${volume.volume.slugFolder}-${volume.volume.id}/${chapter.slugFolder}-${chapter.id}`,
          mangaId: volume.volume.manga,
          pages: chapter.pages,
        };
      }
    }
    const chapter = (page.singleChapters ?? []).find((candidate) => candidate.id === chapterId);
    if (chapter) {
      return {
        chapterURL: `${chapter.slugFolder}-${chapter.id}`,
        mangaId: chapter.manga,
        pages: chapter.pages,
      };
    }
    return null;
  }
}

export const filter = new FilterPreferences();
export const tags = new Tags();
export const types = new Type();
export const jsonParser = new JsonParser();
