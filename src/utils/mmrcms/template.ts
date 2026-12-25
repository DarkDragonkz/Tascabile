import {
  BasicRateLimiter,
  type Chapter,
  type ChapterDetails,
  type ChapterProviding,
  type CloudflareBypassRequestProviding,
  CloudflareError,
  ContentRating,
  type Cookie,
  CookieStorageInterceptor,
  type DiscoverSection,
  type DiscoverSectionItem,
  type DiscoverSectionProviding,
  type Extension,
  type Form,
  type MangaProviding,
  type Metadata,
  type PagedResults,
  PaperbackInterceptor,
  type Request,
  type Response,
  type SearchQuery,
  type SearchResultItem,
  type SearchResultsProviding,
  type SettingsFormProviding,
  type SortingOption,
  type SourceManga,
  type TagSection,
} from "@paperback/types";
import * as cheerio from "cheerio";
import type { Cheerio, CheerioAPI } from "cheerio";
import type { AnyNode } from "domhandler";
import * as htmlparser2 from "htmlparser2";

import { RequestCache } from "../../common/requestCache";
import { currentBaseUrl } from "./settings";

interface MMRCMSSearchMetadata {
  page?: number;
  collectedIds?: string[];
}

class MMRCMSInterceptor extends PaperbackInterceptor {
  private lastBypassPromptAt = 0;

  constructor(
    id: string,
    private readonly getBaseUrl: () => string,
  ) {
    super(id);
  }

  markBypassCompleted(): void {
    this.lastBypassPromptAt = 0;
  }

  private async createBypassError(request: Request): Promise<CloudflareError> {
    const now = Date.now();
    if (now - this.lastBypassPromptAt < 30_000) {
      throw new Error(
        "Cloudflare verification is already in progress. Complete the existing banner and retry.",
      );
    }
    this.lastBypassPromptAt = now;
    return new CloudflareError({
      url: request.url,
      method: request.method ?? "GET",
      headers: {
        "user-agent": await Application.getDefaultUserAgent(),
      },
    });
  }

  override async interceptRequest(request: Request): Promise<Request> {
    request.url = request.url.replace(/^http:\/\//u, "https://");
    const baseUrl = this.getBaseUrl();
    request.headers = {
      ...request.headers,
      referer: `${baseUrl}/`,
      origin: baseUrl,
      "user-agent": await Application.getDefaultUserAgent(),
      accept:
        "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
      "accept-language": "en-US,en;q=0.5",
    };
    return request;
  }

  override async interceptResponse(
    request: Request,
    response: Response,
    data: ArrayBuffer,
  ): Promise<ArrayBuffer> {
    const cfMitigated = response.headers?.["cf-mitigated"];
    if (cfMitigated === "challenge") {
      throw await this.createBypassError(request);
    }
    return data;
  }
}

type MMRCMSImplementation = Extension &
  SearchResultsProviding &
  MangaProviding &
  ChapterProviding &
  CloudflareBypassRequestProviding &
  SettingsFormProviding &
  DiscoverSectionProviding;

export abstract class MMRCMSExtension implements MMRCMSImplementation {
  readonly sourceName = "Read Comics Online";

  get baseUrl(): string {
    return currentBaseUrl();
  }

  requestManager = new MMRCMSInterceptor("main", () => this.baseUrl);
  cookieStorageInterceptor = new CookieStorageInterceptor({
    storage: "stateManager",
  });
  globalRateLimiter = new BasicRateLimiter("rateLimiter", {
    numberOfRequests: 5,
    bufferInterval: 4,
    ignoreImages: true,
  });

  async initialise(): Promise<void> {
    this.requestManager.registerInterceptor();
    this.cookieStorageInterceptor.registerInterceptor();
    this.globalRateLimiter.registerInterceptor();
  }

  abstract getSettingsForm(): Promise<Form>;
  abstract getDiscoverSections(): Promise<DiscoverSection[]>;
  abstract getSortingOptions(): Promise<SortingOption[]>;

  async getDiscoverSectionItems(
    section: DiscoverSection,
    _metadata: Metadata | undefined,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    let sort: string;
    let itemType: "featuredCarouselItem" | "simpleCarouselItem";
    switch (section.id) {
      case "popular_section":
        sort = "views";
        itemType = "featuredCarouselItem";
        break;
      case "latest_section":
        sort = "latest";
        itemType = "simpleCarouselItem";
        break;
      default:
        return { items: [] };
    }

    const url = `${this.baseUrl}/comic-list?sort=${sort}&page=1`;
    const $ = await this.fetchCheerio({ url, method: "GET" });
    const items: DiscoverSectionItem[] = [];
    const seen = new Set<string>();

    this.eachListItem($, (mangaId, title, image) => {
      if (title && mangaId && !seen.has(mangaId)) {
        seen.add(mangaId);
        items.push({
          type: itemType,
          mangaId,
          imageUrl: image,
          title,
          metadata: undefined,
        });
      }
    });

    if (items.length === 0) throw new Error(`${this.sourceName}: Home not recognised.`);
    return { items, metadata: undefined };
  }

  // ----------------------------------------------------------------
  // Search
  // ----------------------------------------------------------------

  async getSearchResults(
    query: SearchQuery<Metadata>,
    metadata: Metadata | undefined,
    sortingOption?: SortingOption,
  ): Promise<PagedResults<SearchResultItem>> {
    const meta = metadata as MMRCMSSearchMetadata | undefined;
    const page = meta?.page ?? 1;
    const titleQuery = (query.title || "").trim();

    const url = titleQuery
      ? `${this.baseUrl}/advanced-search?name=${encodeURIComponent(titleQuery)}&page=${page}`
      : `${this.baseUrl}/comic-list?sort=${sortingOption?.id || "views"}&page=${page}`;
    const $ = await this.fetchCheerio({ url, method: "GET" });
    // Only the previous page is remembered: enough to drop titles that moved
    // across the page boundary while browsing, without growing the metadata.
    const previous = new Set<string>(meta?.collectedIds ?? []);
    const pageIds: string[] = [];
    const results: SearchResultItem[] = [];
    const add = (mangaId: string, title: string, image: string) => {
      if (!title || !mangaId || previous.has(mangaId) || pageIds.includes(mangaId)) return;
      pageIds.push(mangaId);
      results.push({ mangaId, imageUrl: image, title, subtitle: undefined, metadata: undefined });
    };
    if (titleQuery) this.eachSearchItem($, add);
    else this.eachListItem($, add);

    const hasNextPage = $("nav a[rel=next]").length > 0;
    return {
      items: results,
      metadata: hasNextPage ? { page: page + 1, collectedIds: pageIds } : undefined,
    };
  }

  private eachListItem(
    $: CheerioAPI,
    cb: (mangaId: string, title: string, image: string) => void,
  ): void {
    $("div.comic-list-layout .grid > .group").each((_, element) => {
      const el = $(element);
      const link = el.find("a.block.text-sm.font-semibold").first();
      const href = link.attr("href") || "";
      const title = this.decodeTitle(link.text());
      const mangaId = this.parsePath(href);
      const rawSrc = el.find("img").first().attr("src");
      const image = this.guessCover(this.stripDomain(href), rawSrc);
      cb(mangaId, title, image);
    });
  }

  // /advanced-search cards: <a class="group" href="/comic/…"><img><p>Title</p></a>
  private eachSearchItem(
    $: CheerioAPI,
    cb: (mangaId: string, title: string, image: string) => void,
  ): void {
    $(".grid > a.group[href*='/comic/']").each((_, element) => {
      const el = $(element);
      const href = el.attr("href") || "";
      const title = this.decodeTitle(el.find("p").first().text());
      const rawSrc = el.find("img").first().attr("src");
      cb(this.parsePath(href), title, this.guessCover(this.stripDomain(href), rawSrc));
    });
  }

  private decodeTitle(text: string): string {
    return text
      .replace(/\s+/gu, " ")
      .trim()
      .replace(/&#0?39;/gu, "'")
      .replace(/&quot;/gu, '"')
      .replace(/&amp;/gu, "&");
  }

  // ----------------------------------------------------------------
  // Manga details
  // ----------------------------------------------------------------

  async getMangaDetails(mangaId: string): Promise<SourceManga> {
    const url = this.getMangaShareUrl(mangaId);
    const $ = await this.fetchSeries(url);

    const title = $("h1.text-2xl").first().text().trim();
    const rawCover = this.imageFromElement($("img.w-full.rounded-xl").first());
    const image = this.guessCover(this.safeDecode(mangaId), rawCover);
    const description = $("p.text-sm.leading-relaxed").first().text().trim();

    const statusText = $("div.flex.flex-wrap.gap-2 span.rounded-full").first().text().trim();

    const genres: string[] = [];
    $("dl div:contains(Genres:) a").each((_, el) => {
      const g = $(el).text().trim();
      if (g) genres.push(g);
    });

    const authors: string[] = [];
    $("div:has(span:contains(Author:)) > a").each((_, el) => {
      const a = $(el).text().trim();
      if (a) authors.push(a);
    });
    const author = authors.length > 0 ? authors.join(", ") : undefined;

    const tagGroups: TagSection[] = [];
    if (genres.length > 0) {
      tagGroups.push({
        id: "genres",
        title: "Genres",
        tags: genres.map((g) => ({
          id: this.toSafeId(g.toLowerCase().replace(/\s+/g, "-")),
          title: g,
        })),
      });
    }

    return {
      mangaId,
      mangaInfo: {
        primaryTitle: title,
        secondaryTitles: [],
        thumbnailUrl: image,
        author,
        artist: undefined,
        synopsis: description,
        contentRating: ContentRating.EVERYONE,
        status: this.parseStatus(statusText),
        tagGroups,
        shareUrl: url,
      },
    };
  }

  // ----------------------------------------------------------------
  // Chapters
  // ----------------------------------------------------------------

  async getChapters(sourceManga: SourceManga): Promise<Chapter[]> {
    const mangaUrl = this.getMangaShareUrl(sourceManga.mangaId);
    const $ = await this.fetchSeries(mangaUrl);

    const chapters: Chapter[] = [];
    const seen = new Set<string>();
    $(".overflow-hidden.border-ink-600 > a").each((_, element) => {
      const el = $(element);
      const href = el.attr("href") || "";
      if (!href) return;
      const chapterId = this.parsePath(href);
      if (seen.has(chapterId)) return;
      seen.add(chapterId);

      const label = (el.find(".text-brand-400").first().text() || el.text())
        .replace(/\s+/gu, " ")
        .trim()
        .replace(/^#\s*/u, "");
      const slug = this.safeDecode(this.stripDomain(href).split("/").pop() || "");
      const { chapNum, title } = this.chapterNumber(slug, label);
      const dateStr = el.find(".text-slate-500").first().text();

      chapters.push({
        chapterId,
        sourceManga,
        title,
        chapNum,
        publishDate: this.parseDate(dateStr),
        langCode: "🇬🇧",
      });
    });

    return chapters;
  }

  // Issues: "#24" → slug `24`; variants keep a numeric slug ("#1 Noir Edition"
  // → `1.1`). Annuals and specials ("#Annual 5" → `Annual5`, "#1 - Director's
  // Cut") have no issue number of their own: chapter 0, titled by their name.
  private chapterNumber(slug: string, label: string): { chapNum: number; title: string } {
    if (!/^\d+(?:\.\d+)?$/u.test(slug)) return { chapNum: 0, title: label };
    const issue = label.match(/^\d+(?:\.\d+)?(?:\s+(.*))?$/u);
    return { chapNum: Number(slug), title: issue ? (issue[1] ?? "").trim() : label };
  }

  async getChapterDetails(chapter: Chapter): Promise<ChapterDetails> {
    const chapterUrl = this.getMangaShareUrl(chapter.chapterId);
    const $ = await this.fetchCheerio({ url: chapterUrl, method: "GET" });

    const pages: string[] = [];
    $("#reader-all img").each((_, img) => {
      const url = this.imageFromElement($(img));
      if (url) pages.push(url);
    });
    if (pages.length === 0) {
      throw new Error(`${this.sourceName}: no pages found for this chapter.`);
    }

    return {
      id: chapter.chapterId,
      mangaId: chapter.sourceManga.mangaId,
      pages: [...new Set(pages)],
    };
  }

  getMangaShareUrl(mangaId: string): string {
    const path = this.safeDecode(mangaId);
    return `${this.baseUrl}${path.startsWith("/") ? "" : "/"}${path}`;
  }

  // ----------------------------------------------------------------
  // Helpers
  // ----------------------------------------------------------------

  private guessCover(mangaPath: string, url: string | undefined): string {
    if (!url || url.endsWith("no-image.png")) {
      const slug = mangaPath.replace(/\/+$/, "").split("/").pop() || "";
      return `${this.baseUrl}/uploads/manga/${slug}/cover/cover_250x350.jpg`;
    }
    return this.absUrl(url);
  }

  private absUrl(href: string): string {
    let src = href.trim();
    if (!src) return "";
    if (src.startsWith("http://")) {
      const origin = src.replace(/^http:\/\//u, "");
      return `https://wsrv.nl/?url=${encodeURIComponent(origin)}&q=100`;
    }
    if (src.startsWith("https://")) return src;
    if (src.startsWith("//")) return `https:${src}`;
    return src.startsWith("/") ? `${this.baseUrl}${src}` : `${this.baseUrl}/${src}`;
  }

  private stripDomain(href: string): string {
    let cleaned = href.replace(/[?#].*$/, "");
    cleaned = cleaned.replace(/^https?:\/\/[^/]+/, "");
    if (!cleaned.startsWith("/")) cleaned = `/${cleaned}`;
    return cleaned.replace(/\/+$/, "");
  }

  private parsePath(href: string): string {
    return this.toSafeId(this.stripDomain(href));
  }

  private toSafeId(slug: string): string {
    let safe = "";
    for (let index = 0; index < slug.length; index += 1) {
      const unit = slug.charCodeAt(index);
      let char = slug[index] ?? "";

      if (unit >= 0xd800 && unit <= 0xdbff) {
        const next = slug.charCodeAt(index + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          char = slug.slice(index, index + 2);
          index += 1;
        } else {
          char = "\uFFFD";
        }
      } else if (unit >= 0xdc00 && unit <= 0xdfff) {
        char = "\uFFFD";
      }

      if (/^[A-Za-z0-9._\-@()[\]%?#+=/&:]$/u.test(char)) {
        safe += char;
      } else {
        safe += encodeURIComponent(char);
      }
    }
    return safe;
  }

  private safeDecode(id: string): string {
    try {
      return decodeURIComponent(id);
    } catch {
      return id;
    }
  }

  private imageFromElement(img: Cheerio<AnyNode>): string {
    if (!img || img.length === 0) return "";
    let src =
      img.attr("data-background-image") ||
      img.attr("data-cfsrc") ||
      img.attr("data-lazy-src") ||
      img.attr("data-src") ||
      img.attr("src") ||
      "";
    return this.absUrl(src.trim().replace(/#.*$/, ""));
  }

  private parseStatus(status: string): string {
    const s = status.toLowerCase().trim();
    if (!s) return "Unknown";
    if (s.includes("complete") || s.includes("finished")) return "Completed";
    if (s.includes("ongoing") || s.includes("active")) return "Ongoing";
    if (s.includes("drop")) return "Cancelled";
    if (s.includes("hold") || s.includes("hiatus")) return "Hiatus";
    return "Unknown";
  }

  // "09 Oct 2024", read explicitly: JavaScriptCore's free-form Date parsing is
  // not something to rely on.
  private parseDate(text: string): Date | undefined {
    const t = text.trim();
    const m = t.match(/^(\d{1,2}) ([A-Za-z]{3})[a-z]* (\d{4})$/u);
    if (m) {
      const month = [
        "jan",
        "feb",
        "mar",
        "apr",
        "may",
        "jun",
        "jul",
        "aug",
        "sep",
        "oct",
        "nov",
        "dec",
      ].indexOf((m[2] ?? "").toLowerCase());
      if (month >= 0) return new Date(Number(m[3]), month, Number(m[1]));
    }
    const d = new Date(t);
    return t && !isNaN(d.getTime()) ? d : undefined;
  }

  // ----------------------------------------------------------------
  // Cloudflare + fetch
  // ----------------------------------------------------------------

  async cloudflareBypassCompleted(
    _request: Request,
    cookies: Cookie[],
    _localStorage: Record<string, string>,
  ): Promise<void> {
    const fallbackExpiry = new Date(Date.now() + 12 * 60 * 60 * 1000);
    for (const cookie of cookies) {
      if (cookie.expires && cookie.expires.getTime() <= Date.now()) continue;
      this.cookieStorageInterceptor.setCookie(
        cookie.expires ? cookie : { ...cookie, expires: fallbackExpiry },
      );
    }
    this.requestManager.markBypassCompleted();
  }

  private async fetchHtml(request: Request): Promise<string> {
    const [response, data] = await Application.scheduleRequest(request);
    if (response.status === 404) {
      throw new Error("Content not found");
    }
    if (response.status >= 400) {
      throw new Error(`${this.sourceName} HTTP ${response.status}`);
    }
    return Application.arrayBufferToUTF8String(data);
  }

  async fetchCheerio(request: Request): Promise<CheerioAPI> {
    return cheerio.load(htmlparser2.parseDocument(await this.fetchHtml(request)));
  }

  private readonly seriesCache = new RequestCache();

  clearNetworkCache(): void {
    this.seriesCache.clear();
  }

  private async fetchSeries(url: string): Promise<CheerioAPI> {
    const load = async () => {
      const html = await this.fetchHtml({ url, method: "GET" });
      // Checked before caching: an error page answering 200 must not be kept.
      if (!/<h1[^>]*\btext-2xl\b/u.test(html))
        throw new Error(`${this.sourceName}: series page not recognised.`);
      return html;
    };
    return cheerio.load(htmlparser2.parseDocument(await this.seriesCache.get(url, 120, load)));
  }
}
