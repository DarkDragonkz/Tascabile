import {
  AdvancedSearchForm,
  BasicRateLimiter,
  ContentRating,
  DiscoverSectionType,
  Section,
  SelectRow,
  type Chapter,
  type ChapterDetails,
  type ChapterProviding,
  type DiscoverSection,
  type DiscoverSectionItem,
  type DiscoverSectionProviding,
  type Extension,
  type JSONObject,
  type MangaProviding,
  type Metadata,
  type PagedResults,
  type SearchQuery,
  type SearchResultItem,
  type SearchResultsProviding,
  type SourceManga,
} from "@paperback/types";

import { INFO_SYMBOLS, detailInfo, infoItems, relativeDateIt } from "../common/discover";
import { SiteInterceptor } from "../common/interceptors";
import { RequestCache } from "../common/requestCache";
import {
  STATUS_OPTIONS,
  hasNextPage,
  parseChapterImages,
  parseChapters,
  parseGenreOptions,
  parseMangaDetails,
  parseMangaList,
  type MadaraCard,
  type MadaraOption,
} from "./parsers";

export interface MadaraConfig {
  /** Prefix for section and interceptor IDs, e.g. "shinobi". */
  key: string;
  /** Team name shown in subtitles and details. */
  name: string;
  /** Site root without trailing slash. */
  baseUrl: string;
}

type PageMetadata = { page?: number };

interface MadaraSearchMeta extends JSONObject {
  genres: string[];
  status: string[];
}

const LISTS = {
  latest: "latest",
  popular: "views",
  new: "new-manga",
} as const;

function rating({ adult }: { adult: boolean }): ContentRating {
  return adult ? ContentRating.ADULT : ContentRating.EVERYONE;
}

class MadaraSearchForm extends AdvancedSearchForm {
  private genres: string[];
  private status: string[];

  constructor(
    private readonly config: MadaraConfig,
    private readonly genreOptions: MadaraOption[],
    meta: MadaraSearchMeta | undefined,
  ) {
    super();
    this.genres = meta?.genres ?? [];
    this.status = meta?.status ?? [];
  }

  async updateGenres(value: string[]): Promise<void> {
    this.genres = value;
    this.reloadForm();
  }

  async updateStatus(value: string[]): Promise<void> {
    this.status = value;
    this.reloadForm();
  }

  getSearchQueryMetadata(): JSONObject {
    return {
      searchMeta: { genres: this.genres, status: this.status } satisfies MadaraSearchMeta,
    };
  }

  override getSections() {
    const rows = [
      SelectRow("status", {
        title: "Stato",
        value: this.status,
        options: STATUS_OPTIONS,
        minItemCount: 0,
        maxItemCount: STATUS_OPTIONS.length,
        onValueChange: Application.Selector(this as MadaraSearchForm, "updateStatus"),
      }),
    ];
    if (this.genreOptions.length > 0) {
      rows.unshift(
        SelectRow("genres", {
          title: "Generi",
          value: this.genres,
          options: this.genreOptions,
          minItemCount: 0,
          maxItemCount: this.genreOptions.length,
          onValueChange: Application.Selector(this as MadaraSearchForm, "updateGenres"),
        }),
      );
    }
    return [
      Section(
        {
          id: `${this.config.key}_filters`,
          footer: "Con più generi selezionati compaiono solo le serie che li hanno tutti.",
        },
        rows,
      ),
    ];
  }
}

class ChapterListError extends Error {
  constructor(name: string, status: number) {
    super(`${name}: elenco dei capitoli non disponibile (HTTP ${status}).`);
  }
}

/** Shared engine for the Madara WordPress theme; each site passes its own config. */
export class MadaraExtension
  implements
    Extension,
    SearchResultsProviding,
    MangaProviding,
    ChapterProviding,
    DiscoverSectionProviding
{
  readonly requestManager: SiteInterceptor;
  readonly rateLimiter: BasicRateLimiter;
  private readonly cache = new RequestCache();

  constructor(private readonly config: MadaraConfig) {
    this.requestManager = new SiteInterceptor(`${config.key}-main`, config.baseUrl);
    // The Home's three lists go out together, then one request per second on average:
    // Shinobi Scans locks an address out for 24 hours when it asks for too many pages.
    this.rateLimiter = new BasicRateLimiter(`${config.key}-rate`, {
      numberOfRequests: 3,
      bufferInterval: 3,
      ignoreImages: true,
    });
  }

  async initialise(): Promise<void> {
    this.requestManager.registerInterceptor();
    this.rateLimiter.registerInterceptor();
  }

  async getDiscoverSections(): Promise<DiscoverSection[]> {
    const { key, name } = this.config;
    return [
      {
        id: `${key}_latest`,
        title: "Ultimi aggiornamenti",
        subtitle: `I capitoli più recenti di ${name}`,
        type: DiscoverSectionType.chapterUpdates,
      },
      {
        id: `${key}_popular`,
        title: "Più letti",
        subtitle: "Le serie con più visualizzazioni",
        type: DiscoverSectionType.featured,
      },
      {
        id: `${key}_new`,
        title: "Nuove serie",
        subtitle: "Gli ultimi progetti aggiunti",
        type: DiscoverSectionType.simpleCarousel,
      },
    ];
  }

  async getDiscoverSectionItems(
    section: DiscoverSection,
    metadata: Metadata | undefined,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    const list = section.id.slice(this.config.key.length + 1) as keyof typeof LISTS;
    const order = LISTS[list];
    if (!order) return { items: [] };
    const page = (metadata as PageMetadata | undefined)?.page ?? 1;
    // The popular banner is a single page; the other carousels page through the catalogue.
    if (list === "popular" && page > 1) return { items: [] };

    const path = page > 1 ? `/manga/page/${page}/` : "/manga/";
    const url = `${this.config.baseUrl}${path}?m_orderby=${order}`;
    const { cards, next } = await this.fetchList(url, 300, page, page === 1);

    const items = cards.flatMap((card): DiscoverSectionItem[] => {
      if (list === "latest") {
        if (!card.latestChapterId) return [];
        return [
          {
            type: "chapterUpdatesCarouselItem",
            mangaId: card.mangaId,
            chapterId: card.latestChapterId,
            imageUrl: card.imageUrl,
            title: card.title,
            subtitle: card.latestChapterTitle,
            publishDate: card.updatedAt,
            contentRating: rating(card),
          },
        ];
      }
      if (list === "popular") {
        return [
          {
            type: "featuredCarouselItem",
            mangaId: card.mangaId,
            imageUrl: card.imageUrl,
            title: card.title,
            supertitle: card.latestChapterTitle,
            infoItems: infoItems(
              { symbol: INFO_SYMBOLS.date, text: relativeDateIt(card.updatedAt) },
              { symbol: INFO_SYMBOLS.type, text: card.type },
            ),
            contentRating: rating(card),
          },
        ];
      }
      return [
        {
          type: "simpleCarouselItem",
          mangaId: card.mangaId,
          imageUrl: card.imageUrl,
          title: card.title,
          subtitle: card.latestChapterTitle,
          contentRating: rating(card),
        },
      ];
    });
    return { items, metadata: list === "popular" ? undefined : next };
  }

  async getAdvancedSearchForm(query: SearchQuery<Metadata>): Promise<AdvancedSearchForm> {
    const meta = (query.metadata as { searchMeta?: MadaraSearchMeta } | undefined)?.searchMeta;
    let genres: MadaraOption[] = [];
    try {
      // The genre list comes from the site's own search form, so new genres appear by themselves.
      const url = `${this.config.baseUrl}/?s=&post_type=wp-manga`;
      genres = await this.fetch(url, 3_600, (html) => {
        const options = parseGenreOptions(html);
        if (options.length === 0) throw new Error(`${this.config.name}: generi non trovati.`);
        return options;
      });
    } catch {
      // Without the list the form still offers the status filter.
    }
    return new MadaraSearchForm(this.config, genres, meta);
  }

  async getSearchResults(
    query: SearchQuery<Metadata>,
    metadata: Metadata | undefined,
  ): Promise<PagedResults<SearchResultItem>> {
    const page = (metadata as PageMetadata | undefined)?.page ?? 1;
    const meta = (query.metadata as { searchMeta?: MadaraSearchMeta } | undefined)?.searchMeta;
    const params = [`s=${encodeURIComponent(query.title.trim())}`, "post_type=wp-manga"];
    for (const genre of meta?.genres ?? []) params.push(`genre%5B%5D=${encodeURIComponent(genre)}`);
    if ((meta?.genres?.length ?? 0) > 1) params.push("op=1");
    for (const status of meta?.status ?? [])
      params.push(`status%5B%5D=${encodeURIComponent(status)}`);

    const path = page > 1 ? `/page/${page}/` : "/";
    const url = `${this.config.baseUrl}${path}?${params.join("&")}`;
    const { cards, next } = await this.fetchList(url, 60, page);
    return {
      items: cards.map((card) => ({
        mangaId: card.mangaId,
        title: card.title,
        imageUrl: card.imageUrl,
        subtitle: card.latestChapterTitle,
        contentRating: rating(card),
      })),
      metadata: next,
    };
  }

  async getMangaDetails(mangaId: string): Promise<SourceManga> {
    const details = parseMangaDetails(await this.fetchSeries(mangaId));
    if (!details.title)
      throw new Error(`${this.config.name}: scheda della serie non riconosciuta.`);
    return {
      mangaId,
      mangaInfo: {
        primaryTitle: details.title,
        secondaryTitles: details.secondaryTitles,
        thumbnailUrl: details.imageUrl,
        synopsis: details.synopsis,
        author: details.authors.join(", ") || undefined,
        artist: details.artists.join(", ") || undefined,
        status: details.status,
        contentRating: rating(details),
        tagGroups:
          details.genres.length > 0
            ? [{ id: "genres", title: "Generi", tags: details.genres }]
            : [],
        shareUrl: this.getMangaShareUrl(mangaId),
        additionalInfo: detailInfo({
          Fonte: this.config.name,
          Tipologia: details.type,
          Anno: details.released,
        }),
      },
    };
  }

  async getChapters(sourceManga: SourceManga): Promise<Chapter[]> {
    const mangaUrl = this.mangaUrl(sourceManga.mangaId);
    // Current Madara versions load chapters over AJAX; older pages still embed them.
    let failure: ChapterListError | undefined;
    const list = await this.fetchChapterList(mangaUrl).catch((error: unknown) => {
      if (!(error instanceof ChapterListError)) throw error;
      failure = error;
      return "";
    });
    let chapters = parseChapters(list);
    if (chapters.length === 0)
      chapters = parseChapters(await this.fetchSeries(sourceManga.mangaId));
    // Without embedded chapters either, an empty list would hide the failed request.
    if (chapters.length === 0 && failure) throw failure;

    // Keep the site's order even when titles carry no usable number (extras, promos).
    return chapters.map((chapter, index) => ({
      chapterId: chapter.chapterId,
      sourceManga,
      title: chapter.title,
      chapNum: chapter.chapNum,
      volume: chapter.volume,
      publishDate: chapter.publishDate,
      langCode: "it",
      sortingIndex: chapters.length - index,
    }));
  }

  async getChapterDetails(chapter: Chapter): Promise<ChapterDetails> {
    const url = `${this.mangaUrl(chapter.sourceManga.mangaId)}${chapter.chapterId}/?style=list`;
    const pages = await this.fetch(url, 0, parseChapterImages);
    if (pages.length === 0)
      throw new Error(`${this.config.name}: nessuna pagina in questo capitolo.`);
    return { id: chapter.chapterId, mangaId: chapter.sourceManga.mangaId, pages };
  }

  getMangaShareUrl(mangaId: string): string {
    return this.mangaUrl(mangaId);
  }

  private mangaUrl(mangaId: string): string {
    return `${this.config.baseUrl}/manga/${mangaId}/`;
  }

  /** The page itself: details and chapters are read from it separately. */
  private fetchSeries(mangaId: string): Promise<string> {
    return this.fetch(this.mangaUrl(mangaId), 120, (html) => html);
  }

  /** `required`: a Home list always has series, while a search may find none. */
  private fetchList(
    url: string,
    cacheSeconds: number,
    page: number,
    required = false,
  ): Promise<{ cards: MadaraCard[]; next: PageMetadata | undefined }> {
    const parse = (html: string) => {
      const cards = parseMangaList(html);
      if (required && cards.length === 0)
        throw new Error(`${this.config.name}: elenco delle serie non riconosciuto.`);
      const more = cards.length > 0 && hasNextPage(html, page);
      return { cards, next: more ? { page: page + 1 } : undefined };
    };
    return this.fetch(url, cacheSeconds, parse, true);
  }

  private fetchChapterList(mangaUrl: string): Promise<string> {
    const url = `${mangaUrl}ajax/chapters/`;
    return this.cache.get(url, 120, async () => {
      const [response, data] = await Application.scheduleRequest({
        url,
        method: "POST",
        headers: { "x-requested-with": "XMLHttpRequest" },
      });
      const body = Application.arrayBufferToUTF8String(data);
      this.checkAccess(response.status, body);
      // Thrown so that the failure is not cached; getChapters tries the series page first.
      if (response.status >= 400) throw new ChapterListError(this.config.name, response.status);
      return body;
    });
  }

  /**
   * Parsed before caching: a page that is not recognised is not kept, so a retry asks again.
   * `emptyOnNotFound`: the theme answers 404 past the last page of a list or search.
   */
  private fetch<T>(
    url: string,
    cacheSeconds: number,
    parse: (html: string) => T,
    emptyOnNotFound = false,
  ): Promise<T> {
    return this.cache.get(url, cacheSeconds, async () => {
      const [response, data] = await Application.scheduleRequest({ url, method: "GET" });
      if (response.status === 404 && emptyOnNotFound) return parse("");
      if (response.status === 404) throw new Error(`${this.config.name}: contenuto non trovato.`);
      const body = Application.arrayBufferToUTF8String(data);
      this.checkAccess(response.status, body);
      if (response.status >= 400) throw new Error(`${this.config.name} HTTP ${response.status}`);
      return parse(body);
    });
  }

  /** Wordfence, the sites' firewall, explains itself only in the page it answers with. */
  private checkAccess(status: number, body: string): void {
    if (status === 429 || (status >= 400 && /wordfence/iu.test(body))) {
      throw new Error(
        `${this.config.name} ha bloccato temporaneamente la tua connessione. Riprova più tardi.`,
      );
    }
  }
}
