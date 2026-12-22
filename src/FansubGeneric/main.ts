import {
  BasicRateLimiter,
  CookieStorageInterceptor,
  DiscoverSectionType,
  type AdvancedSearchForm,
  type Chapter,
  type ChapterDetails,
  type ChapterProviding,
  type CloudflareBypassRequestProviding,
  type Cookie,
  type DiscoverSection,
  type DiscoverSectionItem,
  type DiscoverSectionProviding,
  type Extension,
  type Form,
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

import { INFO_SYMBOLS, infoItems, relativeDateIt } from "../common/discover";
import { comicDate, isAdult, sortCatalog, type CatalogSort } from "./catalog";
import { chapterLabel, matchesQuery } from "./chapters";
import { hideAdultKey, readSwitch, type FansubConfig, type HomeSection } from "./config";
import { FansubSearchForm, FansubSettingsForm, type FansubSearchMeta } from "./forms";
import type { ComicListItem } from "./models";
import { APIRequests, MainInterceptor } from "./network";
import { absoluteUrl, contentRating, toChapters, toMangaInfo } from "./parsers";

// Cookies from the Cloudflare check without an expiry would otherwise be dropped at once.
const BYPASS_COOKIE_FALLBACK_MS = 12 * 60 * 60 * 1000;

const SECTION_TYPES = {
  updates: DiscoverSectionType.chapterUpdates,
  featured: DiscoverSectionType.featured,
  covers: DiscoverSectionType.simpleCarousel,
} satisfies Record<HomeSection["layout"], DiscoverSectionType>;

function searchMeta(query: SearchQuery<Metadata>): FansubSearchMeta | undefined {
  return (query.metadata as { searchMeta?: FansubSearchMeta } | undefined)?.searchMeta;
}

/** Shared engine for the PizzaReader sites; each one passes its own config. */
export class FansubExtension
  implements
    SettingsFormProviding,
    Extension,
    SearchResultsProviding,
    MangaProviding,
    ChapterProviding,
    DiscoverSectionProviding,
    CloudflareBypassRequestProviding
{
  readonly requestManager: APIRequests;
  readonly mainRateLimiter: BasicRateLimiter;
  readonly mainInterceptor: MainInterceptor;
  // Keeps the Cloudflare clearance (`cf_clearance`) after the in-app check.
  readonly cookieStorageInterceptor = new CookieStorageInterceptor({ storage: "stateManager" });

  constructor(private readonly config: FansubConfig) {
    this.requestManager = new APIRequests(`${config.siteUrl}/api`);
    // Display names contain spaces ("Phoenix Scans"); keep interceptor IDs space-free.
    // Paperback keeps one interceptor per ID: the limiter needs an ID of its own, or
    // registering the main interceptor replaces it and requests are never throttled.
    const interceptorId = `fansub-${config.name.replace(/\s+/gu, "")}`;
    this.mainRateLimiter = new BasicRateLimiter(`${interceptorId}-rate`, {
      numberOfRequests: 4,
      bufferInterval: 1,
      ignoreImages: true,
    });
    this.mainInterceptor = new MainInterceptor(interceptorId, config.siteUrl);
  }

  async initialise(): Promise<void> {
    this.mainInterceptor.registerInterceptor();
    this.cookieStorageInterceptor.registerInterceptor();
    this.mainRateLimiter.registerInterceptor();
  }

  async cloudflareBypassCompleted(
    _request: Request,
    cookies: Cookie[],
    _localStorage: Record<string, string>,
  ): Promise<void> {
    const fallbackExpiry = new Date(Date.now() + BYPASS_COOKIE_FALLBACK_MS);
    for (const cookie of cookies) {
      if (cookie.expires && cookie.expires.getTime() <= Date.now()) continue;
      this.cookieStorageInterceptor.setCookie(
        cookie.expires ? cookie : { ...cookie, expires: fallbackExpiry },
      );
    }
    this.mainInterceptor.markBypassCompleted();
  }

  async getSettingsForm(): Promise<Form> {
    return new FansubSettingsForm(this.config, this);
  }

  async getAdvancedSearchForm(query: SearchQuery<Metadata>): Promise<AdvancedSearchForm> {
    return new FansubSearchForm(this.config, searchMeta(query));
  }

  async getDiscoverSections(): Promise<DiscoverSection[]> {
    return this.config.sections
      .filter(
        ({ toggle, adultOnly }) =>
          !(adultOnly && this.hideAdult()) &&
          (!toggle || readSwitch(toggle.stateKey, toggle.enabled ?? true)),
      )
      .map(({ id, title, subtitle, layout }) => ({
        id,
        title,
        subtitle,
        type: SECTION_TYPES[layout],
      }));
  }

  async getDiscoverSectionItems(
    section: DiscoverSection,
    _metadata: Metadata | undefined,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    const config = this.config.sections.find(({ id }) => id === section.id);
    if (!config) return { items: [] };
    const comics = (await this.loadCatalog()).filter((comic) => config.filter?.(comic) ?? true);
    return {
      items: sortCatalog(comics, config.sort)
        .slice(0, config.limit)
        .flatMap((comic) => this.toHomeItem(comic, config) ?? []),
    };
  }

  async getSearchResults(
    query: SearchQuery<Metadata>,
    _metadata: Metadata | undefined,
  ): Promise<PagedResults<SearchResultItem>> {
    const meta = searchMeta(query);
    const filters = this.config.filters.flatMap(
      ({ id, options }) => options.find((option) => option.id === meta?.[id]?.[0])?.filter ?? [],
    );
    const sort = (meta?.sort?.[0] ?? this.config.defaultSort ?? "recent") as CatalogSort;
    // The readers' own search ignores authors and queries below three letters and rejects
    // slashes; the whole catalogue is one request, so it is filtered here instead.
    const comics = (await this.loadCatalog()).filter(
      (comic) => matchesQuery(comic, query.title) && filters.every((filter) => filter(comic)),
    );
    return {
      items: sortCatalog(comics, sort).map((comic) => ({
        mangaId: comic.slug,
        title: comic.title,
        imageUrl: this.listThumbnail(comic),
        subtitle: comic.author || undefined,
        contentRating: contentRating(comic),
      })),
    };
  }

  async getMangaDetails(mangaId: string): Promise<SourceManga> {
    const comic = await this.requestManager.comic(mangaId);
    return { mangaId, mangaInfo: toMangaInfo(comic, this.config.siteUrl, this.config.name) };
  }

  async getChapters(sourceManga: SourceManga): Promise<Chapter[]> {
    const comic = await this.requestManager.comic(sourceManga.mangaId);
    return toChapters(comic, sourceManga, this.config.name);
  }

  async getChapterDetails(chapter: Chapter): Promise<ChapterDetails> {
    const urls = (await this.requestManager.getChapterPages(chapter.chapterId))
      .map((page) => absoluteUrl(this.config.siteUrl, page))
      .filter(Boolean);
    if (urls.length === 0) throw new Error("Nessuna pagina valida trovata per questo capitolo.");
    return {
      id: chapter.chapterId,
      mangaId: chapter.sourceManga.mangaId,
      pages: [...new Set(urls)],
    };
  }

  async checkApi(): Promise<boolean> {
    try {
      this.clearNetworkCache();
      await this.requestManager.catalog();
      return true;
    } catch {
      return false;
    }
  }

  clearNetworkCache(): void {
    this.requestManager.clearCache();
  }

  private hideAdult(): boolean {
    return readSwitch(hideAdultKey(this.config), false);
  }

  private async loadCatalog(): Promise<ComicListItem[]> {
    const comics = await this.requestManager.catalog();
    return this.hideAdult() ? comics.filter((comic) => !isAdult(comic)) : comics;
  }

  // Full-size covers reach several MB; lists use the site's 150px thumbnail.
  // Manga details keep the original cover.
  private listThumbnail(comic: ComicListItem): string {
    return absoluteUrl(this.config.siteUrl, comic.thumbnail_small || comic.thumbnail);
  }

  private toHomeItem(comic: ComicListItem, section: HomeSection): DiscoverSectionItem | undefined {
    const chapter = comic.last_chapter;
    const item = {
      mangaId: comic.slug,
      imageUrl: this.listThumbnail(comic),
      title: comic.title,
      contentRating: contentRating(comic),
    };
    if (section.layout === "updates") {
      if (!chapter) return undefined;
      return {
        ...item,
        type: "chapterUpdatesCarouselItem",
        chapterId: chapter.url,
        subtitle: chapterLabel(chapter),
        publishDate: comicDate(comic),
      };
    }
    if (section.layout === "featured") {
      return {
        ...item,
        type: "featuredCarouselItem",
        supertitle: chapter ? chapterLabel(chapter) : section.fallbackLabel,
        infoItems: infoItems(
          { symbol: INFO_SYMBOLS.date, text: relativeDateIt(comicDate(comic)) },
          { symbol: INFO_SYMBOLS.author, text: comic.author ?? undefined },
        ),
      };
    }
    return { ...item, type: "simpleCarouselItem", subtitle: comic.author || undefined };
  }
}
