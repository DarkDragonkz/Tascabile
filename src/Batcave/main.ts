import {
  type AdvancedSearchForm,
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
  type MangaProviding,
  type Metadata,
  type PagedResults,
  PaperbackInterceptor,
  type Request,
  type Response,
  type SearchQuery,
  type SearchResultItem,
  type SearchResultsProviding,
  type SourceManga,
  type TagSection,
} from "@paperback/types";
import * as cheerio from "cheerio";
import type { CheerioAPI } from "cheerio";
import * as htmlparser2 from "htmlparser2";

import { INFO_SYMBOLS, infoItems, shortSummary } from "../common/discover";
import { SourceGateway } from "../common/networkGateway";
import { RequestCache } from "../common/requestCache";
import { BatCaveSearchForm, type BatCaveSearchMeta } from "./forms";
import { BatCaveSettingsForm, homeSections } from "./settings";

const BASE_URL = "https://batcave.biz";

// Off and unconfigured by default: then every request takes the native path.
const gateway = new SourceGateway("batcave", ["batcave.biz"]);

interface BatCaveMetadata {
  page?: number;
}

interface BatCaveChapter {
  id: number;
  posi: number;
  title: string;
  date: string;
}

interface BatCaveChaptersData {
  news_id: number;
  chapters: BatCaveChapter[];
  xhash: string;
}

interface BatCaveImagesData {
  images: string[];
}

class BatCaveInterceptor extends PaperbackInterceptor {
  private lastBypassPromptAt = 0;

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
    // The gateway call carries its own headers and never the site's.
    if (gateway.isGatewayRequest(request)) return request;
    request.url = request.url.replace(/^http:\/\//u, "https://");
    request.headers = {
      ...request.headers,
      referer: `${BASE_URL}/`,
      origin: BASE_URL,
      "user-agent": await Application.getDefaultUserAgent(),
      accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
      "accept-language": "en-US,en;q=0.5",
      // Upstream #18775: the site's search started rejecting requests that do
      // not look like a top-level browser navigation, so send the Sec-Fetch
      // metadata a real address-bar navigation would carry.
      "sec-fetch-dest": "document",
      "sec-fetch-mode": "navigate",
      "sec-fetch-site": "none",
      "sec-fetch-user": "?1",
    };
    return request;
  }

  override async interceptResponse(
    request: Request,
    response: Response,
    data: ArrayBuffer,
  ): Promise<ArrayBuffer> {
    if (gateway.isGatewayRequest(request)) return data;
    if (response.headers?.["cf-mitigated"] === "challenge") {
      throw await this.createBypassError(request);
    }
    // DLE anti-bot guard (two variants):
    //  1. Older behaviour: the protected request is redirected to a `/_c` path.
    //  2. Current behaviour: the site serves an HTTP 404 whose body is a
    //     proof-of-work challenge page (a spinner + inline JS that computes a
    //     SHA-256 PoW, POSTs it to `/_v`, then redirects to the real page).
    //     There is NO `cf-mitigated` header and the URL is not rewritten, so it
    //     must be detected by inspecting the response body.
    const finalPath = (response.url || request.url)
      .replace(/^https?:\/\/[^/]+/, "")
      .replace(/^\/+/, "");
    const isChallenge = finalPath.split("/")[0] === "_c" || this.isDleChallengeBody(response, data);
    if (isChallenge) {
      throw await this.createBypassError(request);
    }
    return data;
  }

  /**
   * Detect the DLE proof-of-work interstitial. It is a tiny HTML document
   * (~11 KB) that always POSTs the solved challenge to `/_v` and carries a
   * `token` PoW variable. We only inspect small HTML responses to avoid
   * scanning full manga/reader pages.
   */
  private isDleChallengeBody(response: Response, data: ArrayBuffer): boolean {
    const contentType = response.headers?.["content-type"] ?? "";
    if (contentType && !contentType.includes("text/html")) return false;
    // The interstitial is tiny; real pages are far larger.
    if (data.byteLength > 64 * 1024) return false;
    const body = Application.arrayBufferToUTF8String(data);
    return (
      body.includes('"POST", "/_v"') || (body.includes("pow_nonce") && body.includes("pow_hash"))
    );
  }
}

type BatCaveImplementation = Extension &
  SearchResultsProviding &
  MangaProviding &
  ChapterProviding &
  CloudflareBypassRequestProviding &
  DiscoverSectionProviding;

export class BatCaveExtension implements BatCaveImplementation {
  readonly gateway = gateway;
  private cloudflareSessionReady = false;
  private cloudflareSessionCheck?: Promise<void>;
  requestManager = new BatCaveInterceptor("main");
  cookieStorageInterceptor = new CookieStorageInterceptor({
    storage: "stateManager",
  });
  globalRateLimiter = new BasicRateLimiter("rateLimiter", {
    numberOfRequests: 2,
    bufferInterval: 1,
    ignoreImages: true,
  });

  async initialise(): Promise<void> {
    this.requestManager.registerInterceptor();
    this.cookieStorageInterceptor.registerInterceptor();
    this.globalRateLimiter.registerInterceptor();
    Application.setRedirectHandler(Application.Selector(gateway, "handleRedirect"));
  }

  async getSettingsForm() {
    return new BatCaveSettingsForm(gateway);
  }

  private async ensureCloudflareSession(): Promise<void> {
    if (this.cloudflareSessionReady) return;
    if (!this.cloudflareSessionCheck) {
      this.cloudflareSessionCheck = (async () => {
        const [response] = await gateway.schedule({
          url: BASE_URL,
          method: "GET",
        });
        if (response.status >= 500) {
          throw new Error(`BatCave HTTP ${response.status}`);
        }
        this.cloudflareSessionReady = true;
      })();
    }
    try {
      await this.cloudflareSessionCheck;
    } finally {
      if (!this.cloudflareSessionReady) this.cloudflareSessionCheck = undefined;
    }
  }

  // ----------------------------------------------------------------
  // Discover sections
  // ----------------------------------------------------------------

  async getDiscoverSections(): Promise<DiscoverSection[]> {
    await this.ensureCloudflareSession();
    return homeSections();
  }

  async getAdvancedSearchForm(query: SearchQuery<Metadata>): Promise<AdvancedSearchForm> {
    const meta = query.metadata as { searchMeta?: BatCaveSearchMeta } | undefined;
    return new BatCaveSearchForm(meta?.searchMeta);
  }

  async getDiscoverSectionItems(
    section: DiscoverSection,
    metadata: Metadata | undefined,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    const meta = metadata as BatCaveMetadata | undefined;
    const page = meta?.page ?? 1;

    // Upstream #18516: "Latest" no longer goes through the search endpoint
    // (sorting by editdate there returned the wrong set); it reads the site's
    // own paginated front page instead, which uses a different item markup.
    if (section.id === "latest") {
      const $ = await this.fetchCheerio({
        url: `${BASE_URL}/page/${page}`,
        method: "GET",
      });

      const items: DiscoverSectionItem[] = [];
      $("#content-load > .latest.grid-item").each((_, element) => {
        const el = $(element);
        const link = el.find(".latest__title > a").first();
        const href = link.attr("href") || "";
        // ownText(): the anchor's own text node, excluding child elements.
        const title = link.clone().children().remove().end().text().trim();
        if (!href || !title) return;
        const img = el.find(".latest__img img").first();
        const imageUrl = this.absoluteUrl(img.attr("data-src") || img.attr("src") || "");
        items.push({
          type: "simpleCarouselItem",
          mangaId: this.parsePath(href),
          imageUrl,
          title,
          metadata: undefined,
        });
      });

      if (items.length === 0 && page === 1) throw new Error("BatCave: Home not recognised.");
      const hasNextPage = $("li.pagination a[href]").length > 0;
      return { items, metadata: hasNextPage ? { page: page + 1 } : undefined };
    }

    const sort =
      section.id === "most_read"
        ? "news_read"
        : section.id === "recently_added"
          ? "date"
          : "rating";
    const $ = await this.fetchBrowse(page, sort, "desc");

    const items: DiscoverSectionItem[] = [];
    this.eachListItem($, (parsed) => {
      if (section.id === "top_rated") {
        items.push({
          type: "featuredCarouselItem",
          mangaId: parsed.mangaId,
          imageUrl: parsed.imageUrl,
          title: parsed.title,
          summary: shortSummary(parsed.summary),
          infoItems: infoItems(
            { symbol: INFO_SYMBOLS.publisher, text: parsed.meta[0] },
            { symbol: INFO_SYMBOLS.year, text: parsed.meta[1] },
          ),
          metadata: undefined,
        });
        return;
      }
      items.push({
        type: "simpleCarouselItem",
        mangaId: parsed.mangaId,
        imageUrl: parsed.imageUrl,
        title: parsed.title,
        metadata: undefined,
      });
    });

    if (items.length === 0 && page === 1) throw new Error("BatCave: Home not recognised.");
    const hasNextPage = this.hasNextPage($);
    return { items, metadata: hasNextPage ? { page: page + 1 } : undefined };
  }

  // ----------------------------------------------------------------
  // Search
  // ----------------------------------------------------------------

  async getSearchResults(
    query: SearchQuery<Metadata>,
    metadata: Metadata | undefined,
  ): Promise<PagedResults<SearchResultItem>> {
    const meta = metadata as BatCaveMetadata | undefined;
    const page = meta?.page ?? 1;

    const titleQuery = (query.title || "").trim();
    const searchMeta = (query.metadata as { searchMeta?: BatCaveSearchMeta } | undefined)
      ?.searchMeta;

    let $: CheerioAPI;
    if (titleQuery) {
      // Text search: GET /search/{query}/[page/N/]
      let url = `${BASE_URL}/search/${encodeURIComponent(titleQuery)}`;
      if (page > 1) url += `/page/${page}/`;
      $ = await this.fetchCheerio({ url, method: "GET" });
    } else {
      // Filter browse.
      $ = await this.fetchFilterBrowse(searchMeta, page);
    }

    const results: SearchResultItem[] = [];
    this.eachListItem($, (parsed) => {
      results.push({
        mangaId: parsed.mangaId,
        imageUrl: parsed.imageUrl,
        title: parsed.title,
        subtitle: undefined,
        metadata: undefined,
      });
    });

    const hasNextPage = this.hasNextPage($);
    return {
      items: results,
      metadata: hasNextPage ? { page: page + 1 } : undefined,
    };
  }

  private async fetchBrowse(page: number, sort: string, direction: string): Promise<CheerioAPI> {
    let url = `${BASE_URL}/comix/`;
    if (page > 1) url += `page/${page}/`;

    if (!sort) {
      return this.fetchCheerio({ url, method: "GET" });
    }

    const body = [
      `dlenewssortby=${encodeURIComponent(sort)}`,
      `dledirection=${encodeURIComponent(direction)}`,
      "set_new_sort=dle_sort_cat_1",
      "set_direction_sort=dle_direction_cat_1",
    ].join("&");

    return this.fetchCheerioPost(url, body);
  }

  private async fetchFilterBrowse(
    searchMeta: BatCaveSearchMeta | undefined,
    page: number,
  ): Promise<CheerioAPI> {
    let filterPath = "";
    const yearFrom = (searchMeta?.yearFrom ?? "").trim();
    const yearTo = (searchMeta?.yearTo ?? "").trim();
    if (yearFrom) filterPath += `y[from]=${encodeURIComponent(yearFrom)}/`;
    if (yearTo) filterPath += `y[to]=${encodeURIComponent(yearTo)}/`;
    const filtersApplied = filterPath.length > 0;

    let url = BASE_URL;
    if (filtersApplied) {
      url += `/ComicList/${filterPath}`;
    } else {
      url += "/comix/";
    }
    if (page > 1) url += `page/${page}/`;

    const sort = searchMeta?.sort?.[0] ?? "";
    const direction = searchMeta?.direction?.[0] ?? "desc";

    if (!sort) {
      return this.fetchCheerio({ url, method: "GET" });
    }

    const setSort = filtersApplied ? "dle_sort_xfilter" : "dle_sort_cat_1";
    const setDir = filtersApplied ? "dle_direction_xfilter" : "dle_direction_cat_1";
    const body = [
      `dlenewssortby=${encodeURIComponent(sort)}`,
      `dledirection=${encodeURIComponent(direction)}`,
      `set_new_sort=${setSort}`,
      `set_direction_sort=${setDir}`,
    ].join("&");

    return this.fetchCheerioPost(url, body);
  }

  private eachListItem(
    $: CheerioAPI,
    cb: (parsed: {
      mangaId: string;
      title: string;
      imageUrl: string;
      summary: string;
      meta: string[];
    }) => void,
  ): void {
    $("#dle-content > .readed").each((_, element) => {
      const el = $(element);
      const link = el.find(".readed__title > a").first();
      const href = link.attr("href") || "";
      const title = link.clone().children().remove().end().text().trim();
      if (!href || !title) return;
      const img = el.find("img").first();
      const imageUrl = this.absoluteUrl(img.attr("data-src") || img.attr("src") || "");
      const summary = el.find(".readed__info").first().text().replace(/\s+/g, " ").trim();
      const meta = el
        .find(".readed__meta-item")
        .toArray()
        .map((item) => $(item).text().trim())
        .filter(Boolean);
      cb({ mangaId: this.parsePath(href), title, imageUrl, summary, meta });
    });
  }

  private hasNextPage($: CheerioAPI): boolean {
    const lastChild = $("div.pagination__pages").children().last();
    return lastChild.length > 0 && lastChild.prop("tagName") === "A";
  }

  // ----------------------------------------------------------------
  // Manga details
  // ----------------------------------------------------------------

  async getMangaDetails(mangaId: string): Promise<SourceManga> {
    const url = this.mangaUrl(mangaId);
    const $ = await this.fetchSeries(url);

    const title = $("header.page__header h1").first().text().trim() || this.safeDecode(mangaId);
    const thumbnailUrl = this.absoluteUrl($("div.page__poster img").first().attr("src") || "");
    const synopsis = $("div.page__text").first().text().trim();
    const author = this.listValue($, "Writer");
    const artist = this.listValue($, "Artist");
    const statusText = this.listValue($, "Release type");

    const genres = $("div.page__tags a[href*='/ComicList/g=']")
      .map((_, el) => $(el).text().trim())
      .get()
      .filter((g) => g.length > 0);

    const tagGroups: TagSection[] = [
      {
        id: "genres",
        title: "Genres",
        tags: genres.map((g) => ({
          id: this.toSafeId(g.toLowerCase().replace(/\s+/g, "-")),
          title: g,
        })),
      },
    ];

    return {
      mangaId,
      mangaInfo: {
        primaryTitle: title,
        secondaryTitles: [],
        thumbnailUrl,
        author: author || undefined,
        artist: artist || undefined,
        synopsis,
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
    const url = this.mangaUrl(sourceManga.mangaId);
    const $ = await this.fetchSeries(url);

    const data = this.extractData<BatCaveChaptersData>($);
    if (!data) throw new Error("BatCave: chapter list not found on the series page.");

    const seriesTitle = $("header.page__header h1").first().text().trim();
    const chapters: Chapter[] = [];
    for (const chap of data.chapters ?? []) {
      chapters.push({
        chapterId: `reader/${data.news_id}/${chap.id}${data.xhash}`,
        sourceManga,
        title: this.chapterTitle(chap, seriesTitle),
        chapNum: chap.posi,
        publishDate: this.parseDate(chap.date),
        langCode: "🇬🇧",
      });
    }
    return chapters;
  }

  async getChapterDetails(chapter: Chapter): Promise<ChapterDetails> {
    // Pages are served by a JSON API rather than being embedded in the reader
    // HTML (`window.__DATA__`). The chapterId is stored as
    // `reader/<news_id>/<chap.id><xhash>`; extract the numeric news_id and the
    // leading-digit chapter_id (dropping the trailing xhash), then POST them to
    // the getChapterData endpoint.
    const decoded = this.safeDecode(chapter.chapterId);
    const afterReader = decoded.includes("reader/")
      ? decoded.substring(decoded.indexOf("reader/") + "reader/".length)
      : decoded;
    const slashIdx = afterReader.indexOf("/");
    const newsId = slashIdx >= 0 ? afterReader.substring(0, slashIdx) : afterReader;
    const rawId = slashIdx >= 0 ? afterReader.substring(slashIdx + 1) : "";
    const chapterId = rawId.match(/^\d+/)?.[0] ?? rawId;

    const data = await this.fetchJson<{ data?: BatCaveImagesData }>({
      url: `${BASE_URL}/engine/ajax/controller.php?mod=api&action=reader/getChapterData`,
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ news_id: newsId, chapter_id: chapterId }),
    });

    const pages: string[] = [];
    for (const img of data?.data?.images ?? []) {
      const trimmed = (img || "").trim();
      if (!trimmed) continue;
      pages.push(this.absoluteUrl(trimmed));
    }
    if (pages.length === 0) throw new Error("BatCave: no pages returned for this chapter.");

    return {
      id: chapter.chapterId,
      mangaId: chapter.sourceManga.mangaId,
      pages,
    };
  }

  getMangaShareUrl(mangaId: string): string {
    return this.mangaUrl(mangaId);
  }

  // ----------------------------------------------------------------
  // Helpers
  // ----------------------------------------------------------------

  private extractData<T>($: CheerioAPI): T | undefined {
    const scripts = $("script")
      .map((_, el) => $(el).html() || "")
      .get();
    const script = scripts.find((s) => s.includes("window.__DATA__"));
    if (!script) return undefined;
    const raw = script
      .substring(script.indexOf("window.__DATA__ = ") + "window.__DATA__ = ".length)
      .trim();
    const jsonStr = raw.substring(0, raw.lastIndexOf(";"));
    try {
      return JSON.parse(jsonStr) as T;
    } catch {
      return undefined;
    }
  }

  // `<li><div>Writer:</div> <a>Name</a>, <a>Name</a></li>` → "Name, Name".
  private listValue($: CheerioAPI, label: string): string {
    const row = $(".page__list > li")
      .filter((_, li) => $(li).children("div").first().text().trim().replace(/:$/u, "") === label)
      .first()
      .clone();
    row.children("div").first().remove();
    return row.text().replace(/\s+/gu, " ").trim();
  }

  private mangaUrl(mangaId: string): string {
    const slug = this.safeDecode(mangaId);
    if (slug.startsWith("http")) return slug;
    return `${BASE_URL}/${slug.replace(/^\/+/, "")}`;
  }

  private parsePath(href: string): string {
    const decoded = this.safeDecode(href);
    const cleaned = decoded.replace(/#.*$/, "");
    // Match keiyoushi's setUrlWithoutDomain(absUrl("href")): store the path
    // verbatim with no trailing-slash manipulation. BatCave hrefs are DLE
    // article URLs ending in `.html`.
    const slug = cleaned.startsWith("http")
      ? cleaned.replace(/^https?:\/\/[^/]+\//, "")
      : cleaned.replace(/^\/+/, "");
    return this.toSafeId(slug);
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

  private absoluteUrl(src: string): string {
    const value = (src || "").trim();
    if (!value) return "";
    if (value.startsWith("data:") || value.startsWith("blob:")) return value;
    if (value.startsWith("http://")) {
      const rest = value.slice("http://".length);
      const host = (rest.match(/^[^/?#:]+/u)?.[0] ?? "").toLowerCase();
      if (host === "batcave.biz" || host.endsWith(".batcave.biz")) return "https://" + rest;
      return "https://wsrv.nl/?url=" + encodeURIComponent(rest) + "&q=100";
    }
    if (value.startsWith("https://")) return value;
    if (value.startsWith("//")) return "https:" + value;
    return value.startsWith("/") ? BASE_URL + value : BASE_URL + "/" + value;
  }

  private parseStatus(status: string): string {
    const s = (status || "").toLowerCase();
    if (s.includes("ongoing")) return "Ongoing";
    if (s.includes("completed")) return "Completed";
    return "Unknown";
  }

  // "7.10.2026"
  private parseDate(dateText: string | undefined): Date | undefined {
    const m = dateText?.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/u);
    return m ? new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1])) : undefined;
  }

  private chapterTitle(chapter: BatCaveChapter, seriesTitle: string): string {
    const title = chapter.title.trim();
    const own =
      seriesTitle && title.startsWith(seriesTitle) ? title.slice(seriesTitle.length) : title;
    const issue = own.trim().match(/^#\s*(\d+(?:\.\d+)?)(?:\s+(.*))?$/u);
    return issue && Number(issue[1]) === chapter.posi ? (issue[2] ?? "") : own.trim();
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
    this.cloudflareSessionReady = true;
    this.cloudflareSessionCheck = undefined;
  }

  private async fetchHtml(request: Request): Promise<string> {
    const [response, data] = await gateway.schedule(request);
    if (response.status === 404) {
      throw new Error(`Content not found: ${request.url}`);
    }
    if (response.status >= 400) {
      throw new Error(`BatCave HTTP ${response.status}: ${request.url}`);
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
      if (!/<header[^>]*\bpage__header\b/u.test(html))
        throw new Error(`BatCave: series page not recognised.`);
      return html;
    };
    return cheerio.load(htmlparser2.parseDocument(await this.seriesCache.get(url, 120, load)));
  }

  async fetchJson<T>(request: Request): Promise<T | undefined> {
    const [response, data] = await gateway.schedule(request);
    if (response.status === 404) {
      throw new Error(`Content not found: ${request.url}`);
    }
    if (response.status >= 400) {
      throw new Error(`BatCave HTTP ${response.status}: ${request.url}`);
    }
    const str = Application.arrayBufferToUTF8String(data);
    try {
      return JSON.parse(str) as T;
    } catch {
      return undefined;
    }
  }

  async fetchCheerioPost(url: string, body: string): Promise<CheerioAPI> {
    return this.fetchCheerio({
      url,
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
      },
      body,
    });
  }
}

export const Batcave = new BatCaveExtension();
