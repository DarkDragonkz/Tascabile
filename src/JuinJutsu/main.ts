import {
  BasicRateLimiter,
  ContentRating,
  DiscoverSectionType,
  Form,
  Section,
  type Chapter,
  type ChapterDetails,
  type ChapterProviding,
  type DiscoverSection,
  type DiscoverSectionItem,
  type DiscoverSectionProviding,
  type Extension,
  type MangaProviding,
  type Metadata,
  type PagedResults,
  type Request,
  type SearchQuery,
  type SearchResultItem,
  type SearchResultsProviding,
  type SettingsFormProviding,
  type SourceManga,
} from "@paperback/types";

import {
  INFO_SYMBOLS,
  detailInfo,
  formatDateIt,
  infoItems,
  relativeDateIt,
  shortSummary,
} from "../common/discover";
import { SwitchRow, readSwitch } from "../common/formRows";
import { SiteInterceptor } from "../common/interceptors";
import { NetworkGateway } from "../common/networkGateway";
import { NetworkGatewayControls } from "../common/networkGatewayForm";
import { RequestCache } from "../common/requestCache";
import {
  API_URL,
  BASE_URL,
  matchesQuery,
  parseChapterPages,
  parseComicDetails,
  parseComicList,
  parseGatewayCatalog,
  parseLatestChapters,
  type JuinComic,
} from "./parsers";

const HIDE_ADULT_KEY = "juinjutsu.hideAdult";
// The API's largest page: the catalogue (~120 series) takes two requests.
const CATALOG_PAGE_SIZE = 100;
const MAX_CATALOG_PAGES = 20;

function hideAdult(): boolean {
  return readSwitch(HIDE_ADULT_KEY, false);
}

function rating(comic: JuinComic): ContentRating {
  return comic.adult ? ContentRating.ADULT : ContentRating.EVERYONE;
}

class JuinJutsuSettingsForm extends Form {
  private readonly hideAdult = new SwitchRow(
    {
      id: "hide_adult",
      stateKey: HIDE_ADULT_KEY,
      title: "Nascondi contenuti per adulti",
      enabled: false,
    },
    () => this.reloadForm(),
  );
  private readonly gatewayControls: NetworkGatewayControls;

  constructor(source: JuinJutsuExtension) {
    super();
    this.gatewayControls = new NetworkGatewayControls(
      source.gateway,
      () => {
        source.clearNetworkCache();
        Application.invalidateDiscoverSections();
        this.reloadForm();
      },
      () => this.reloadForm(),
    );
  }

  override getSections() {
    return [
      Section({ id: "juinjutsu_content", footer: "Il filtro viene applicato a Home e ricerca." }, [
        this.hideAdult.row(),
      ]),
      this.gatewayControls.section(),
    ];
  }
}

class JuinJutsuInterceptor extends SiteInterceptor {
  constructor(private readonly gateway: NetworkGateway<JuinComic[]>) {
    // Pages under /content/ answer 403 to a foreign Referer (hotlink protection).
    super("juinjutsu-main", BASE_URL);
  }

  override async interceptRequest(request: Request): Promise<Request> {
    return this.gateway.isGatewayRequest(request) ? request : super.interceptRequest(request);
  }
}

class JuinJutsuExtension
  implements
    Extension,
    SearchResultsProviding,
    MangaProviding,
    ChapterProviding,
    DiscoverSectionProviding,
    SettingsFormProviding
{
  readonly gateway = new NetworkGateway<JuinComic[]>();
  readonly requestManager = new JuinJutsuInterceptor(this.gateway);
  readonly rateLimiter = new BasicRateLimiter("juinjutsu-rate", {
    numberOfRequests: 4,
    bufferInterval: 1,
    ignoreImages: true,
  });
  private readonly cache = new RequestCache();

  async initialise(): Promise<void> {
    this.requestManager.registerInterceptor();
    this.rateLimiter.registerInterceptor();
    Application.setRedirectHandler(Application.Selector(this.gateway, "handleRedirect"));
  }

  async getSettingsForm(): Promise<Form> {
    return new JuinJutsuSettingsForm(this);
  }

  clearNetworkCache(): void {
    this.cache.clear();
  }

  async getDiscoverSections(): Promise<DiscoverSection[]> {
    return [
      {
        id: "juinjutsu_latest",
        title: "Ultimi capitoli",
        subtitle: "Le uscite più recenti del Juin Jutsu Team",
        type: DiscoverSectionType.chapterUpdates,
      },
      {
        id: "juinjutsu_ongoing",
        title: "In corso",
        subtitle: "Serie con capitoli pubblicati di recente",
        type: DiscoverSectionType.featured,
      },
      {
        id: "juinjutsu_catalog",
        title: "Catalogo",
        subtitle: "Tutte le serie in ordine alfabetico",
        type: DiscoverSectionType.simpleCarousel,
      },
    ];
  }

  async getDiscoverSectionItems(
    section: DiscoverSection,
    _metadata: Metadata | undefined,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    if (section.id === "juinjutsu_catalog") {
      return {
        items: (await this.loadCatalog()).map((comic) => ({
          type: "simpleCarouselItem",
          mangaId: comic.mangaId,
          imageUrl: comic.thumbnailUrl,
          title: comic.title,
          subtitle: comic.author || undefined,
          contentRating: rating(comic),
        })),
      };
    }

    const latest = `${API_URL}/chapters/orderby/desc_created/per_page/30`;
    const updates = (await this.fetch(latest, 300, parseLatestChapters)).filter(
      (update) => !(hideAdult() && update.comic.adult),
    );

    if (section.id === "juinjutsu_latest") {
      return {
        items: updates.map(({ comic, chapter }) => ({
          type: "chapterUpdatesCarouselItem",
          mangaId: comic.mangaId,
          chapterId: chapter.chapterId,
          imageUrl: comic.thumbnailUrl,
          title: comic.title,
          subtitle: chapter.label,
          publishDate: chapter.publishDate,
          contentRating: rating(comic),
        })),
      };
    }

    // One banner per series, in order of its latest chapter.
    const seen = new Set<string>();
    const items: DiscoverSectionItem[] = [];
    for (const { comic, chapter } of updates) {
      if (seen.has(comic.mangaId)) continue;
      seen.add(comic.mangaId);
      items.push({
        type: "featuredCarouselItem",
        mangaId: comic.mangaId,
        imageUrl: comic.coverUrl,
        title: comic.title,
        supertitle: chapter.label,
        summary: shortSummary(comic.synopsis),
        infoItems: infoItems(
          { symbol: INFO_SYMBOLS.date, text: relativeDateIt(chapter.publishDate) },
          { symbol: INFO_SYMBOLS.author, text: comic.author },
        ),
        contentRating: rating(comic),
      });
    }
    return { items };
  }

  async getSearchResults(
    query: SearchQuery<Metadata>,
    _metadata: Metadata | undefined,
  ): Promise<PagedResults<SearchResultItem>> {
    // The API has no search endpoint: the whole catalogue is small, so filter it locally.
    const comics = (await this.loadCatalog()).filter((comic) => matchesQuery(comic, query.title));
    return {
      items: comics.map((comic) => ({
        mangaId: comic.mangaId,
        title: comic.title,
        imageUrl: comic.thumbnailUrl,
        subtitle: comic.author || undefined,
        contentRating: rating(comic),
      })),
    };
  }

  async getMangaDetails(mangaId: string): Promise<SourceManga> {
    const { comic, chapters } = await this.fetchComic(mangaId);
    const latest = chapters[0];
    return {
      mangaId,
      mangaInfo: {
        primaryTitle: comic.title,
        secondaryTitles: [],
        thumbnailUrl: comic.coverUrl,
        synopsis: comic.synopsis,
        author: comic.author || undefined,
        artist: comic.artist || undefined,
        contentRating: rating(comic),
        shareUrl: this.getMangaShareUrl(mangaId),
        additionalInfo: detailInfo({
          Fonte: "Juin Jutsu Team",
          Capitoli: chapters.length > 0 ? String(chapters.length) : undefined,
          "Ultimo capitolo": latest ? formatDateIt(latest.publishDate) : undefined,
          "Su Juin Jutsu dal": formatDateIt(comic.createdAt),
        }),
      },
    };
  }

  async getChapters(sourceManga: SourceManga): Promise<Chapter[]> {
    const { chapters } = await this.fetchComic(sourceManga.mangaId);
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
    const url = `${API_URL}/chapter/id/${chapter.chapterId}`;
    const pages = await this.fetch(url, 0, parseChapterPages);
    if (pages.length === 0) throw new Error("Juin Jutsu: nessuna pagina in questo capitolo.");
    return { id: chapter.chapterId, mangaId: chapter.sourceManga.mangaId, pages };
  }

  getMangaShareUrl(mangaId: string): string {
    return `${BASE_URL}/series/${mangaId}/`;
  }

  private async loadCatalog(): Promise<JuinComic[]> {
    const comics = await this.gateway.load(
      (request) =>
        // The gateway has pages of its own size and ends with an empty one.
        this.loadCatalogPages(1, async (page) =>
          parseGatewayCatalog(await request(`/v1/juinjutsu/catalog?page=${page}`)),
        ),
      () =>
        this.loadCatalogPages(CATALOG_PAGE_SIZE, async (page) => {
          const url = `${API_URL}/comics/per_page/${CATALOG_PAGE_SIZE}/page/${page}`;
          // The API answers 404 past the last page, but the first one always exists.
          return this.fetch(url, 1_800, parseComicList, page > 1);
        }),
    );
    return comics
      .filter((comic) => !(hideAdult() && comic.adult))
      .sort((a, b) => a.title.localeCompare(b.title, "it"));
  }

  /** Loads pages in order until one has fewer than `fullPage` series. */
  private async loadCatalogPages(
    fullPage: number,
    loadPage: (page: number) => Promise<JuinComic[]>,
  ): Promise<JuinComic[]> {
    const comics: JuinComic[] = [];
    for (let page = 1; page <= MAX_CATALOG_PAGES; page++) {
      const batch = await loadPage(page);
      comics.push(...batch);
      if (batch.length < fullPage) return comics;
    }
    throw new Error("Juin Jutsu: catalogo incompleto.");
  }

  private fetchComic(mangaId: string): Promise<ReturnType<typeof parseComicDetails>> {
    const url = `${API_URL}/comic/stub/${encodeURIComponent(mangaId)}`;
    return this.fetch(url, 120, parseComicDetails);
  }

  /**
   * Parsed before caching: an unreadable answer is not kept, so a retry asks again.
   * `allowNotFound` turns the API's 404 past the last catalogue page into an empty list.
   */
  private fetch<T>(
    url: string,
    cacheSeconds: number,
    parse: (body: string) => T,
    allowNotFound = false,
  ): Promise<T> {
    return this.cache.get(url, cacheSeconds, async () => {
      const [response, data] = await Application.scheduleRequest({ url, method: "GET" });
      if (response.status === 404 && allowNotFound) return parse('{"comics":[]}');
      if (response.status === 404) throw new Error("Juin Jutsu: contenuto non trovato.");
      if (response.status >= 400) throw new Error(`Juin Jutsu HTTP ${response.status}`);
      return parse(Application.arrayBufferToUTF8String(data));
    });
  }
}

export const JuinJutsu = new JuinJutsuExtension();
