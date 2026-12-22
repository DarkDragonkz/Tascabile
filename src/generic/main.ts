/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Copyright © 2026 Inkdex */
/* Modifications Copyright © 2026 DarkDragonkz */

import {
  BasicRateLimiter,
  DiscoverSectionType,
  type AdvancedSearchForm,
  type Chapter,
  type ChapterDetails,
  type ChapterProviding,
  type ContentRating,
  type DiscoverSection,
  type DiscoverSectionItem,
  type DiscoverSectionProviding,
  type Extension,
  type Form,
  type MangaProviding,
  type PagedResults,
  type SearchQuery,
  type SearchResultItem,
  type SearchResultsProviding,
  type SettingsFormProviding,
  type SortingOption,
  type SourceManga,
} from "@paperback/types";

import { INFO_SYMBOLS, detailInfo, infoItems, shortSummary } from "../common/discover";
import { filters } from "./filters";
import { Forms } from "./forms";
import type {
  ArchivePage,
  HomePage,
  MangaMetadata,
  MangaWorldSearchMetadata,
  OptionItem,
  SeriesCard,
  SeriesPage,
  TrendingChapter,
} from "./models";
import { MainInterceptor, Requests, type ArchiveQuery } from "./network";
import {
  PageFormatError,
  parseArchive,
  parseFeedGenres,
  parseHome,
  parseReader,
  parseSeries,
} from "./parsers";
import {
  ARCHIVE_CACHE_SECONDS,
  HOME_CACHE_SECONDS,
  MANGA_CACHE_SECONDS,
  READER_CACHE_SECONDS,
  getFavoriteGenres,
  hiddenGenres,
  hiddenTypes,
  isGenreHidden,
  isTypeHidden,
  orderExploreFilters,
  ratingOf,
  visibleRating,
} from "./preferences";
import { MangaWorldAdvancedSearchForm } from "./search";
import { SeriesGenres } from "./seriesGenres";

type Items = PagedResults<DiscoverSectionItem>;
type RatedCard<T> = T & { contentRating: ContentRating | undefined };

/** Home sections with their setting; "Per te" also needs at least one favourite genre. */
const SECTIONS: (DiscoverSection & { setting: string; enabledByDefault: boolean })[] = [
  {
    id: "popular_section",
    title: "In tendenza",
    subtitle: "I capitoli più letti",
    type: DiscoverSectionType.featured,
    setting: "popular_section_enabled",
    enabledByDefault: true,
  },
  {
    id: "updated_section",
    title: "Ultimi capitoli",
    subtitle: "Ultimi capitoli pubblicati",
    type: DiscoverSectionType.chapterUpdates,
    setting: "update_section_enabled",
    enabledByDefault: true,
  },
  {
    id: "new_fav_type_section",
    title: "Per te",
    subtitle: "Nuove aggiunte dei tuoi generi preferiti",
    type: DiscoverSectionType.simpleCarousel,
    setting: "fav_section_enabled",
    enabledByDefault: true,
  },
  {
    id: "new_manga_section",
    title: "Nuove aggiunte",
    subtitle: "Le serie aggiunte più di recente",
    type: DiscoverSectionType.simpleCarousel,
    setting: "new_section_enabled",
    enabledByDefault: true,
  },
  {
    id: "mese_section",
    title: "Più letti del mese",
    subtitle: "I più letti del mese su MangaWorld",
    type: DiscoverSectionType.prominentCarousel,
    setting: "mese_section_enabled",
    enabledByDefault: true,
  },
  {
    id: "most_read_section",
    title: "Più letti",
    subtitle: "I titoli più popolari",
    type: DiscoverSectionType.simpleCarousel,
    setting: "most_read_section_enabled",
    enabledByDefault: false,
  },
  {
    id: "type_section",
    title: "Esplora per tipologia",
    subtitle: "Manga, manhwa, manhua e altro",
    type: DiscoverSectionType.genres,
    setting: "type_section_enabled",
    enabledByDefault: true,
  },
  {
    id: "genre_section",
    title: "Esplora per genere",
    subtitle: "Trova nuovi titoli per genere",
    type: DiscoverSectionType.genres,
    setting: "genre_section_enabled",
    enabledByDefault: true,
  },
];

export class MangaWorldSource
  implements
    SettingsFormProviding,
    Extension,
    SearchResultsProviding,
    MangaProviding,
    ChapterProviding,
    DiscoverSectionProviding
{
  readonly requestManager: Requests;
  readonly mainInterceptor: MainInterceptor;
  // Paperback keeps one interceptor per ID: limiter and interceptor need different ones.
  readonly mainRateLimiter = new BasicRateLimiter("rateLimiter", {
    numberOfRequests: 5,
    bufferInterval: 1,
    ignoreImages: true,
  });
  private readonly seriesGenres = new SeriesGenres((mangaId) => this.fetchGenres(mangaId));

  constructor(readonly baseUrl: string) {
    this.requestManager = new Requests(baseUrl);
    this.mainInterceptor = new MainInterceptor("main", baseUrl);
  }

  async initialise(): Promise<void> {
    this.mainRateLimiter.registerInterceptor();
    this.mainInterceptor.registerInterceptor();
  }

  // Settings and search

  async loadFilters(force = false): Promise<void> {
    // Through `page` so that sections loading together share one request.
    const url = `${this.baseUrl}/archive`;
    await filters.load(() => this.requestManager.page(url, 0, (html) => html), force);
  }

  async getSettingsForm(): Promise<Form> {
    // The form holds the connection check: it opens even when the site gives no filters.
    await this.loadFilters().catch(() => {});
    return new Forms(this);
  }

  async getAdvancedSearchForm(
    query: SearchQuery<MangaWorldSearchMetadata>,
  ): Promise<AdvancedSearchForm> {
    await this.loadFilters();
    return new MangaWorldAdvancedSearchForm(query);
  }

  async getSortingOptions(): Promise<SortingOption[]> {
    // Sorting is optional: a site that does not answer must not block the search.
    await this.loadFilters().catch(() => {});
    return filters.sorts.map((item) => ({ id: item.id, label: item.value }));
  }

  async getSearchResults(
    query: SearchQuery<MangaWorldSearchMetadata>,
    metadata: MangaMetadata | undefined,
    sorting: SortingOption | undefined,
  ): Promise<PagedResults<SearchResultItem>> {
    const { genres = {}, types = {}, status, year } = query.metadata ?? {};
    const withState = (choices: Record<string, string>, state: string) =>
      Object.keys(choices).filter((id) => choices[id] === state);

    const { items, metadata: next } = await this.archive(metadata, {
      title: query.title.toString(),
      genres: withState(genres, "included"),
      excludedGenres: withState(genres, "excluded"),
      types: withState(types, "included"),
      excludedTypes: withState(types, "excluded"),
      status,
      year,
      sort: sorting?.id,
    });
    return {
      items: items.map((card) => ({
        mangaId: card.mangaId,
        imageUrl: this.listCover(card.image),
        title: card.title,
        subtitle: card.authors || card.type,
        contentRating: card.contentRating,
      })),
      metadata: next,
    };
  }

  // Series, chapters and reader

  async getMangaDetails(mangaId: string): Promise<SourceManga> {
    const page = await this.series(mangaId);
    const { facts } = page;
    return {
      mangaId,
      mangaInfo: {
        primaryTitle: page.title,
        secondaryTitles: page.alternativeTitles,
        thumbnailUrl: page.image,
        synopsis: page.synopsis,
        author: facts.autore ?? "",
        artist: facts.artista ?? "",
        status: facts.stato ?? "",
        contentRating: ratingOf(page.genres.map((genre) => genre.id)),
        tagGroups: [{ id: "genres", title: "Generi", tags: page.genres }],
        additionalInfo: detailInfo({
          Fansub: fansubOf(page),
          Tipologia: facts.tipo,
          Anno: facts["anno di uscita"],
          Visualizzazioni: facts.visualizzazioni,
          Lingua: "Italiano 🇮🇹",
        }),
        shareUrl: this.seriesUrl(mangaId),
      },
    };
  }

  async getChapters(sourceManga: SourceManga): Promise<Chapter[]> {
    const page = await this.series(sourceManga.mangaId);
    const version = fansubOf(page);
    return page.chapters.map((chapter): Chapter => {
      const volume = firstNumber(chapter.volume);
      return {
        chapterId: chapter.chapterId,
        sourceManga,
        langCode: "it",
        chapNum: firstNumber(chapter.name) ?? 0,
        // Paperback shows the number already: "Capitolo 356" alone is not a title.
        title: /^capitolo\s*\d+(?:[.,]\d+)?$/iu.test(chapter.name) ? "" : chapter.name,
        version,
        ...(volume === undefined ? {} : { volume }),
        ...(chapter.publishDate ? { publishDate: chapter.publishDate } : {}),
      };
    });
  }

  async getChapterDetails(chapter: Chapter): Promise<ChapterDetails> {
    const { mangaId } = chapter.sourceManga;
    // `style=list` is the site's own address for the reader with every page.
    const url = `${this.seriesUrl(mangaId)}/read/${chapter.chapterId}?style=list`;
    const pages = await this.requestManager.page(url, READER_CACHE_SECONDS, parseReader);
    return { id: chapter.chapterId, mangaId, pages };
  }

  // Home

  async getDiscoverSections(): Promise<DiscoverSection[]> {
    return SECTIONS.filter(
      ({ id, setting, enabledByDefault }) =>
        ((Application.getState(setting) as boolean | undefined) ?? enabledByDefault) &&
        (id !== "new_fav_type_section" || getFavoriteGenres().length > 0),
    ).map(({ id, title, subtitle, type }) => ({ id, title, subtitle, type }));
  }

  async getDiscoverSectionItems(
    section: DiscoverSection,
    metadata: MangaMetadata | undefined,
  ): Promise<Items> {
    switch (section.id) {
      case "popular_section":
        return this.trendingSection();
      case "updated_section":
        return this.latestSection(metadata);
      case "mese_section":
        return this.monthSection();
      case "most_read_section":
        return this.archiveSection(metadata, { sort: "most_read" });
      case "new_manga_section":
        return this.archiveSection(metadata, { sort: "newest" });
      case "new_fav_type_section":
        return this.archiveSection(metadata, { sort: "newest", genres: getFavoriteGenres() });
      case "type_section":
        await this.loadFilters();
        return exploreSection(filters.types, ["Manga", "Manhwa", "Manhua"], "types");
      case "genre_section":
        await this.loadFilters();
        return exploreSection(filters.genres, ["Azione", "Avventura", "Fantasy"], "genres");
      default:
        return { items: [] };
    }
  }

  private async trendingSection(): Promise<Items> {
    const { trending } = await this.home();
    // The most read chapters often include runs of the same series (One Piece 28, 29, 30…):
    // show each series once, with the chapters it is trending for.
    const groups = new Map<string, TrendingChapter[]>();
    for (const item of required(trending, "capitoli di tendenza non riconosciuti")) {
      groups.set(item.mangaId, [...(groups.get(item.mangaId) ?? []), item]);
    }
    return {
      items: [...groups.values()].flatMap((chapters): DiscoverSectionItem[] => {
        const card = chapters[0]!;
        const contentRating = visibleRating(card.genres, card.type);
        if (!contentRating) return [];
        return [
          {
            type: "featuredCarouselItem",
            mangaId: card.mangaId,
            imageUrl: this.listCover(card.image),
            title: card.title,
            supertitle: trendingChapters(chapters.map((item) => item.chapter)),
            summary: shortSummary(card.summary),
            infoItems: infoItems(
              { symbol: INFO_SYMBOLS.type, text: card.type },
              { symbol: INFO_SYMBOLS.status, text: card.status },
            ),
            contentRating,
          },
        ];
      }),
    };
  }

  private async latestSection(metadata: MangaMetadata | undefined): Promise<Items> {
    const page = metadata?.page ?? 1;
    const { latest, hasNextPage } = await this.home(page);
    const cards = await this.rate(required(latest, "ultimi capitoli non riconosciuti"));
    return {
      items: cards.map((card) => ({
        type: "chapterUpdatesCarouselItem",
        mangaId: card.mangaId,
        chapterId: card.chapterId,
        imageUrl: this.smallCover(card.image),
        title: card.title,
        subtitle: card.chapter,
        contentRating: card.contentRating,
      })),
      metadata: hasNextPage ? { page: page + 1 } : undefined,
    };
  }

  private async monthSection(): Promise<Items> {
    const { month } = await this.home();
    const cards = await this.rate(required(month, "classifica del mese non riconosciuta"));
    return {
      items: cards.map((card) => ({
        type: "prominentCarouselItem",
        mangaId: card.mangaId,
        imageUrl: this.listCover(card.image),
        title: card.title,
        subtitle: [card.type, card.reads && `${card.reads} letture`].filter(Boolean).join(" · "),
        contentRating: card.contentRating,
      })),
    };
  }

  private async archiveSection(
    metadata: MangaMetadata | undefined,
    query: ArchiveQuery,
  ): Promise<Items> {
    const { items, metadata: next } = await this.archive(metadata, query);
    return {
      items: items.map((card) => ({
        type: "simpleCarouselItem",
        mangaId: card.mangaId,
        imageUrl: this.listCover(card.image),
        title: card.title,
        subtitle: card.type,
        contentRating: card.contentRating,
      })),
      metadata: next,
    };
  }

  // Pages

  private seriesUrl(mangaId: string): string {
    return `${this.baseUrl}/manga/${mangaId}`;
  }

  /** One request and one read for the details and the chapters of a series. */
  private async series(mangaId: string): Promise<SeriesPage> {
    return this.requestManager.page(this.seriesUrl(mangaId), MANGA_CACHE_SECONDS, parseSeries);
  }

  private async home(page = 1): Promise<HomePage> {
    const url = page === 1 ? this.baseUrl : `${this.baseUrl}/?page=${page}`;
    const home = await this.requestManager.page(url, HOME_CACHE_SECONDS, parseHome);
    for (const { mangaId, genres } of home.trending) this.seriesGenres.learn(mangaId, genres);
    return home;
  }

  /**
   * Archive results without the hidden series. Exclusions are made by the site, so that pages
   * stay full; the check on every card is what guarantees them.
   */
  private async archive(
    metadata: MangaMetadata | undefined,
    { excludedTypes = [], ...query }: ArchiveQuery & { excludedTypes?: string[] },
  ): Promise<PagedResults<RatedCard<ArchivePage["cards"][number]>>> {
    const page = metadata?.page ?? 1;
    const excludedGenres = [...new Set([...(query.excludedGenres ?? []), ...hiddenGenres()])];
    const url = this.requestManager.archiveUrl(page, {
      ...query,
      excludedGenres,
      types: allowedTypes(query.types ?? [], [...excludedTypes, ...hiddenTypes()]),
    });
    const result = await this.requestManager.page(url, ARCHIVE_CACHE_SECONDS, parseArchive);
    if (page === 1 && result.total > 0)
      required(result.cards, "elenco delle serie non riconosciuto");
    // Without genres every 18+ series would pass for one suitable for everyone.
    if (result.cards.length >= 5) {
      required(
        result.cards.flatMap((card) => card.genres),
        "generi delle serie non riconosciuti",
      );
    }

    return {
      items: result.cards.flatMap((card) => {
        this.seriesGenres.learn(card.mangaId, card.genres);
        const contentRating = visibleRating(card.genres, card.type);
        const excluded =
          card.genres.some((genre) => excludedGenres.includes(genre)) ||
          excludedTypes.includes(card.type.toLowerCase());
        return contentRating && !excluded ? [{ ...card, contentRating }] : [];
      }),
      metadata: result.hasNextPage ? { page: page + 1 } : undefined,
    };
  }

  /**
   * Rates and filters the series of lists without genres. Genres that cannot be read matter
   * only to users who hide some: for the others the series is shown without a rating.
   */
  private async rate<T extends SeriesCard>(cards: T[]): Promise<RatedCard<T>[]> {
    const mustKnow = hiddenGenres().length > 0;
    const genres = await this.seriesGenres
      .resolve(cards.map((card) => card.mangaId))
      .catch((error: unknown) => {
        if (mustKnow) throw error;
        return new Map<string, string[]>();
      });
    return cards.flatMap((card) => {
      const known = genres.get(card.mangaId);
      const contentRating = visibleRating(known ?? [], card.type);
      if (!contentRating || (!known && mustKnow)) return [];
      return [{ ...card, contentRating: known && contentRating }];
    });
  }

  private async fetchGenres(mangaId: string): Promise<string[]> {
    const feed = `${this.baseUrl}/rss/manga/${mangaId.split("/")[0]}.xml`;
    const genres = await this.requestManager.page(feed, 0, parseFeedGenres).catch(() => undefined);
    return genres ?? (await this.series(mangaId)).genres.map((genre) => genre.id);
  }

  // Covers

  /** Covers are the site's originals, except animated GIFs: one alone can weigh 8 MB. */
  private listCover(url: string): string {
    return /\.gif(?:\?|$)/iu.test(url) ? this.smallCover(url) : url;
  }

  /** The site's own 240×360 copy of a cover, right for the small list of latest chapters. */
  private smallCover(url: string): string {
    const path = url.match(/^https:\/\/cdn\.[^/]+\/((?:mangas|volumes)\/.+)$/u)?.[1];
    return path ? `${this.baseUrl}/thumbs/card/${path}` : url;
  }
}

/** An empty list where the site always has one means that the page has changed. */
function required<T>(list: T[], problem: string): T[] {
  if (list.length === 0) throw new PageFormatError(problem);
  return list;
}

/** The site can only include types: excluding some means asking for all the others. */
function allowedTypes(included: string[], excluded: string[]): string[] {
  if (excluded.length === 0) return included;
  const wanted = included.length > 0 ? included : filters.typeIds();
  const allowed = wanted.filter((type) => !excluded.includes(type));
  return allowed.length > 0 ? allowed : included;
}

function exploreSection(options: OptionItem[], first: string[], field: "genres" | "types"): Items {
  return {
    items: orderExploreFilters(options, first)
      // "Doujinshi" is both a genre and a type: hiding one hides both tiles.
      .filter((item) => !isGenreHidden(item.id) && !isTypeHidden(item.id))
      .map((item) => ({
        type: "genresCarouselItem",
        name: item.value,
        searchQuery: { title: "", metadata: { [field]: { [item.id]: "included" } } },
        contentRating: ratingOf([item.id]),
      })),
  };
}

function fansubOf(page: SeriesPage): string {
  return page.facts.fansub || "Ufficiale";
}

/** "Capitolo 28.5" → 28.5, "Volume 03" → 3; undefined for names without a number ("Oneshot"). */
function firstNumber(name: string): number | undefined {
  const match = name.match(/\d+(?:[.,]\d+)?/u)?.[0];
  return match === undefined ? undefined : Number(match.replace(",", "."));
}

/** "Capitolo 31"; a run of chapters reads "Capitoli 28–32"; others "Capitolo 5 e altri 2". */
export function trendingChapters(names: string[]): string {
  const [first = ""] = names;
  if (names.length < 2) return first;
  const numbers = names.map((name) => Number(name.match(/\d+(?:\.\d+)?/u)?.[0]));
  if (numbers.every(Number.isFinite)) {
    const min = Math.min(...numbers);
    const max = Math.max(...numbers);
    if (max - min === names.length - 1) return `Capitoli ${min}–${max}`;
  }
  return `${first} e altri ${names.length - 1}`;
}
