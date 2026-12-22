// Second half of `npm run sync:comics`: Tascabile's own files and fixes over the upstream
// sources downloaded by sync-comic-readers.mjs. Every patch names the code it expects and
// stops the build when upstream changes it.
import { copyFile, readFile, writeFile } from "node:fs/promises";

async function patchExact(path, label, target, replacement) {
  const source = await readFile(path, "utf8");
  if (!source.includes(target)) {
    throw new Error(`${label} changed; review generated source before building.`);
  }
  await writeFile(path, source.replace(target, replacement));
}

async function patchRegex(path, label, pattern, replacement) {
  const source = await readFile(path, "utf8");
  if (!pattern.test(source)) {
    throw new Error(`${label} changed; review generated source before building.`);
  }
  await writeFile(path, source.replace(pattern, replacement));
}

const BATCAVE = "src/Batcave/main.ts";
const MMRCMS = "src/utils/mmrcms/template.ts";

// Written for Tascabile, not patched. RCO's upstream icon is the generic MMRCMS "CMS" one.
for (const [from, to] of [
  ["Batcave/forms.ts", "Batcave/forms.ts"],
  ["Batcave/settings.ts", "Batcave/settings.ts"],
  ["ReadComicsOnline/main.ts", "ReadComicsOnline/main.ts"],
  ["ReadComicsOnline/settings.ts", "ReadComicsOnline/settings.ts"],
  ["ReadComicsOnline/icon.png", "ReadComicsOnline/static/icon.png"],
  ["mmrcms/settings.ts", "utils/mmrcms/settings.ts"],
]) {
  await copyFile(`scripts/comics/${from}`, `src/${to}`);
}

// ---------------------------------------------------------------- Versions, descriptions, badges

// Same labels and colours as BADGES.comics and BADGES.english in src/common/badges.ts.
const COMICS_BADGES = `  badges: [
    { label: "Comics", textColor: "#ffffff", backgroundColor: "#263238" },
    { label: "EN 🇬🇧", textColor: "#ffffff", backgroundColor: "#012169" },
  ],`;

await patchExact(
  "src/Batcave/pbconfig.ts",
  "BatCave settings capability",
  "    SourceIntents.CLOUDFLARE_BYPASS_PROVIDING,",
  "    SourceIntents.CLOUDFLARE_BYPASS_PROVIDING,\n    SourceIntents.SETTINGS_FORM_PROVIDING,",
);
await patchExact(
  "src/Batcave/pbconfig.ts",
  "BatCave version",
  '  version: "1.4.12.1",',
  '  version: "1.4.12.12",',
);
await patchExact(
  "src/Batcave/pbconfig.ts",
  "BatCave description",
  '  description:\n    "BatCave - custom source (batcave.biz). Converted from keiyoushi.",',
  '  description:\n    "English comics from BatCave with a dedicated Home, advanced search and a persistent Cloudflare session.",',
);
await patchExact("src/Batcave/pbconfig.ts", "BatCave badges", "  badges: [],", COMICS_BADGES);

await patchExact(
  "src/ReadComicsOnline/pbconfig.ts",
  "Read Comics Online version",
  '  version: "1.4.15.2",',
  '  version: "1.4.15.11",',
);
await patchExact(
  "src/ReadComicsOnline/pbconfig.ts",
  "Read Comics Online description",
  '  description: "Read Comics Online - MMRCMS source (readcomicsonline.ru). Converted from keiyoushi.",',
  '  description:\n    "English comics from Read Comics Online with a dedicated Home, sortable browsing and a persistent Cloudflare session.",',
);
await patchRegex(
  "src/ReadComicsOnline/pbconfig.ts",
  "Read Comics Online badges",
  /  badges: \[[\s\S]*?\n  \],\n  developers:/u,
  `${COMICS_BADGES}\n  developers:`,
);

// ---------------------------------------------------------------- BatCave Home and settings

await patchExact(
  BATCAVE,
  "BatCave settings import",
  'import { BatCaveSearchForm, BatCaveSearchMeta } from "./forms";',
  'import { BatCaveSearchForm, BatCaveSearchMeta } from "./forms";\nimport { BatCaveSettingsForm } from "./settings";',
);
await patchExact(
  BATCAVE,
  "BatCave settings provider",
  `  async initialise(): Promise<void> {
    this.requestManager.registerInterceptor();
    this.cookieStorageInterceptor.registerInterceptor();
    this.globalRateLimiter.registerInterceptor();
  }
`,
  `  async initialise(): Promise<void> {
    this.requestManager.registerInterceptor();
    this.cookieStorageInterceptor.registerInterceptor();
    this.globalRateLimiter.registerInterceptor();
  }

  async getSettingsForm() {
    return new BatCaveSettingsForm();
  }
`,
);
await patchExact(
  BATCAVE,
  "BatCave dedicated discover UI",
  `  async getDiscoverSections(): Promise<DiscoverSection[]> {
    await this.ensureCloudflareSession();
    return [
      {
        id: "popular",
        title: "Popular",
        type: DiscoverSectionType.featured,
      },
      {
        id: "latest",
        title: "Latest Updates",
        type: DiscoverSectionType.simpleCarousel,
      },
    ];
  }`,
  `  private sectionEnabled(key: string): boolean {
    const value = Application.getState(key);
    return typeof value === "boolean" ? value : true;
  }

  async getDiscoverSections(): Promise<DiscoverSection[]> {
    await this.ensureCloudflareSession();
    const sections: DiscoverSection[] = [];
    if (this.sectionEnabled("batcave.ui.latest")) {
      sections.push({
        id: "latest",
        title: "Latest Updates",
        type: DiscoverSectionType.simpleCarousel,
      });
    }
    if (this.sectionEnabled("batcave.ui.topRated")) {
      sections.push({
        id: "top_rated",
        title: "Top Rated",
        type: DiscoverSectionType.featured,
      });
    }
    if (this.sectionEnabled("batcave.ui.mostRead")) {
      sections.push({
        id: "most_read",
        title: "Most Read",
        type: DiscoverSectionType.simpleCarousel,
      });
    }
    if (this.sectionEnabled("batcave.ui.recentlyAdded")) {
      sections.push({
        id: "recently_added",
        title: "Recently Added",
        type: DiscoverSectionType.simpleCarousel,
      });
    }
    return sections;
  }`,
);
await patchExact(
  BATCAVE,
  "BatCave discover sort routing",
  `    // Popular -> sort "rating" desc, POST to /comix/.
    const $ = await this.fetchBrowse(page, "rating", "desc");`,
  `    const sort =
      section.id === "most_read"
        ? "news_read"
        : section.id === "recently_added"
          ? "date"
          : "rating";
    const $ = await this.fetchBrowse(page, sort, "desc");`,
);

// Covers and pages load straight from BatCave over HTTPS. Its hosts refuse image proxies:
// on 2 November 2026 images.weserv.nl got 403 for a Latest cover (answered as 404) while
// the same URL loaded directly (200), so the Latest proxy is gone. BatCave's own hosts
// serve HTTPS, so their `http://` URLs are upgraded; only other hosts' `http://` images,
// never seen on the site, keep the HTTPS proxy that iOS ATS requires.
const BATCAVE_IMAGE_HELPERS = `  private absoluteUrl(src: string): string {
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
  }`;

await patchRegex(
  BATCAVE,
  "BatCave split cover and chapter image routing",
  /  private absoluteUrl\(src: string\): string \{[\s\S]*?\n  \}\n\n  private parseStatus/u,
  `${BATCAVE_IMAGE_HELPERS}\n\n  private parseStatus`,
);

// Only 404 used to be an error: a 403 without a Cloudflare challenge, a 429 or a 5xx
// page was parsed as a valid page, so search showed "0 results" and details a fake
// series. Every status from 400 is an error now. Cloudflare challenges and BatCave's
// DLE guard are still raised by the response interceptors before these helpers run.
function patchAll(source, label, target, replacement, expected) {
  const parts = source.split(target);
  if (parts.length - 1 !== expected) {
    throw new Error(`${label} changed; review generated source before building.`);
  }
  return parts.join(replacement);
}

const BATCAVE_NOT_FOUND = [
  "    if (response.status === 404) {",
  "      throw new Error(`Content not found: ${request.url}`);",
  "    }",
].join("\n");
await writeFile(
  BATCAVE,
  patchAll(
    await readFile(BATCAVE, "utf8"),
    "BatCave HTTP errors",
    BATCAVE_NOT_FOUND,
    BATCAVE_NOT_FOUND +
      "\n    if (response.status >= 400) {\n" +
      "      throw new Error(`BatCave HTTP ${response.status}: ${request.url}`);\n" +
      "    }",
    2,
  ),
);

const MMRCMS_NOT_FOUND = [
  "    if (response.status === 404) {",
  '      throw new Error("Content not found");',
  "    }",
].join("\n");
await writeFile(
  MMRCMS,
  patchAll(
    await readFile(MMRCMS, "utf8"),
    "MMRCMS HTTP errors",
    MMRCMS_NOT_FOUND,
    MMRCMS_NOT_FOUND +
      "\n    if (response.status >= 400) {\n" +
      "      throw new Error(`${this.sourceName} HTTP ${response.status}`);\n" +
      "    }",
    2,
  ),
);

// Featured "Top rated" banners: synopsis plus publisher/year badges from the list markup.
await patchExact(
  BATCAVE,
  "BatCave featured helpers import",
  'import * as cheerio from "cheerio";',
  'import { INFO_SYMBOLS, infoItems, shortSummary } from "../common/discover";\nimport * as cheerio from "cheerio";',
);
await patchExact(
  BATCAVE,
  "BatCave list item details type",
  "      mangaId: string;\n      title: string;\n      imageUrl: string;\n    }) => void,",
  "      mangaId: string;\n      title: string;\n      imageUrl: string;\n      summary: string;\n      meta: string[];\n    }) => void,",
);
await patchExact(
  BATCAVE,
  "BatCave list item details",
  "      cb({ mangaId: this.parsePath(href), title, imageUrl });",
  [
    '      const summary = el.find(".readed__info").first().text().replace(/\\s+/g, " ").trim();',
    "      const meta = el",
    '        .find(".readed__meta-item")',
    "        .toArray()",
    "        .map((item) => $(item).text().trim())",
    "        .filter(Boolean);",
    "      cb({ mangaId: this.parsePath(href), title, imageUrl, summary, meta });",
  ].join("\n"),
);
await patchExact(
  BATCAVE,
  "BatCave featured top rated details",
  [
    "    this.eachListItem($, (parsed) => {",
    "      items.push({",
    '        type: "featuredCarouselItem",',
    "        mangaId: parsed.mangaId,",
    "        imageUrl: parsed.imageUrl,",
    "        title: parsed.title,",
    "        metadata: undefined,",
    "      });",
    "    });",
  ].join("\n"),
  [
    "    this.eachListItem($, (parsed) => {",
    '      if (section.id === "top_rated") {',
    "        items.push({",
    '          type: "featuredCarouselItem",',
    "          mangaId: parsed.mangaId,",
    "          imageUrl: parsed.imageUrl,",
    "          title: parsed.title,",
    "          summary: shortSummary(parsed.summary),",
    "          infoItems: infoItems(",
    "            { symbol: INFO_SYMBOLS.publisher, text: parsed.meta[0] },",
    "            { symbol: INFO_SYMBOLS.year, text: parsed.meta[1] },",
    "          ),",
    "          metadata: undefined,",
    "        });",
    "        return;",
    "      }",
    "      items.push({",
    '        type: "simpleCarouselItem",',
    "        mangaId: parsed.mangaId,",
    "        imageUrl: parsed.imageUrl,",
    "        title: parsed.title,",
    "        metadata: undefined,",
    "      });",
    "    });",
  ].join("\n"),
);

// Series details (live page, 27 Oct 2026): Writer/Artist values are links, so
// ownText() — which drops child elements — returned nothing; the "In
// collections" block reuses `div.page__tags` for user folders ("All of DC 1535"),
// which leaked into the genres. Read the row after its label and keep only the
// genre links (`/ComicList/g=<id>/`).
await patchExact(
  BATCAVE,
  "BatCave details rows",
  [
    "    const author = this.ownText(",
    '      $(".page__list > li:has(> div:contains(Writer))").first(),',
    "    );",
    "    const artist = this.ownText(",
    '      $(".page__list > li:has(> div:contains(Artist))").first(),',
    "    );",
    "    const statusText = this.ownText(",
    '      $(".page__list > li:has(> div:contains(Release type))").first(),',
    "    );",
    "",
    '    const genres = $("div.page__tags a")',
  ].join("\n"),
  [
    '    const author = this.listValue($, "Writer");',
    '    const artist = this.listValue($, "Artist");',
    '    const statusText = this.listValue($, "Release type");',
    "",
    "    const genres = $(\"div.page__tags a[href*='/ComicList/g=']\")",
  ].join("\n"),
);
await patchExact(
  BATCAVE,
  "BatCave details row helper",
  "  private ownText(el: Cheerio<AnyNode>): string {\n    return el.clone().children().remove().end().text().trim();\n  }",
  [
    '  // `<li><div>Writer:</div> <a>Name</a>, <a>Name</a></li>` → "Name, Name".',
    "  private listValue($: CheerioAPI, label: string): string {",
    '    const row = $(".page__list > li")',
    "      .filter(",
    "        (_, li) =>",
    '          $(li).children("div").first().text().trim().replace(/:$/u, "") === label,',
    "      )",
    "      .first()",
    "      .clone();",
    '    row.children("div").first().remove();',
    '    return row.text().replace(/\\s+/gu, " ").trim();',
    "  }",
  ].join("\n"),
);
await patchExact(
  BATCAVE,
  "BatCave unused ownText imports",
  'import { CheerioAPI, Cheerio } from "cheerio";\nimport type { AnyNode } from "domhandler";\n',
  'import { CheerioAPI } from "cheerio";\n',
);

// Read Comics Online against the live site (27 Oct 2026), in the MMRCMS template
// (Read Comics Online is its only consumer):
// - title search used the JSON autocomplete, which stops at 8 suggestions
//   ("batman" → 8 of several pages); use the site's paginated /advanced-search;
// - browsing stopped after 5 pages although the list keeps going;
// - the synopsis paragraph is no longer `p.mt-5`, so it was always empty;
// - "#Annual 2025" became chapter 2025 and "#Annual 5" collided with issue #5:
//   the issue number comes from the chapter slug, annuals/specials get 0 and
//   keep their name; "#24" alone has no title beyond the number;
// - some list titles are double-encoded ("Tangle &amp;amp; Whisper").
await patchRegex(
  MMRCMS,
  "MMRCMS search and list parsing",
  /  async getSearchResults\([\s\S]*?\n  \}\n\n  \/\/ -+\n  \/\/ Manga details/u,
  `  async getSearchResults(
    query: SearchQuery<Metadata>,
    metadata: Metadata | undefined,
    sortingOption?: SortingOption,
  ): Promise<PagedResults<SearchResultItem>> {
    const meta = metadata as MMRCMSSearchMetadata | undefined;
    const page = meta?.page ?? 1;
    const titleQuery = (query.title || "").trim();

    const url = titleQuery
      ? \`\${this.baseUrl}/advanced-search?name=\${encodeURIComponent(titleQuery)}&page=\${page}\`
      : \`\${this.baseUrl}/comic-list?sort=\${sortingOption?.id || "views"}&page=\${page}\`;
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
      .replace(/\\s+/gu, " ")
      .trim()
      .replace(/&#0?39;/gu, "'")
      .replace(/&quot;/gu, '"')
      .replace(/&amp;/gu, "&");
  }

  // ----------------------------------------------------------------
  // Manga details`,
);
await patchExact(
  MMRCMS,
  "MMRCMS synopsis",
  '    const description = $("p.mt-5.text-sm").first().text().trim();',
  '    const description = $("p.text-sm.leading-relaxed").first().text().trim();',
);
await patchRegex(
  MMRCMS,
  "MMRCMS chapter numbering",
  /    const mangaTitle = \$\("h1\.text-2xl"\)\.first\(\)\.text\(\)\.trim\(\);\n\n    const chapters[\s\S]*?\n    return chapters;\n  \}/u,
  `    const chapters: Chapter[] = [];
    const seen = new Set<string>();
    $(".overflow-hidden.border-ink-600 > a").each((_, element) => {
      const el = $(element);
      const href = el.attr("href") || "";
      if (!href) return;
      const chapterId = this.parsePath(href);
      if (seen.has(chapterId)) return;
      seen.add(chapterId);

      const label = (el.find(".text-brand-400").first().text() || el.text())
        .replace(/\\s+/gu, " ")
        .trim()
        .replace(/^#\\s*/u, "");
      const slug = this.safeDecode(this.stripDomain(href).split("/").pop() || "");
      const { chapNum, title } = this.chapterNumber(slug, label);
      const dateStr = el.find(".text-slate-500").first().text();

      chapters.push({
        chapterId,
        sourceManga,
        title,
        chapNum,
        publishDate: this.parseDate(dateStr),
        langCode: this.langCode,
      });
    });

    return chapters;
  }

  // Issues: "#24" → slug \`24\`; variants keep a numeric slug ("#1 Noir Edition"
  // → \`1.1\`). Annuals and specials ("#Annual 5" → \`Annual5\`, "#1 - Director's
  // Cut") have no issue number of their own: chapter 0, titled by their name.
  private chapterNumber(slug: string, label: string): { chapNum: number; title: string } {
    if (!/^\\d+(?:\\.\\d+)?$/u.test(slug)) return { chapNum: 0, title: label };
    const issue = label.match(/^\\d+(?:\\.\\d+)?(?:\\s+(.*))?$/u);
    return { chapNum: Number(slug), title: issue ? (issue[1] ?? "").trim() : label };
  }`,
);
await patchRegex(
  MMRCMS,
  "MMRCMS chapter name helper",
  /  private cleanChapterName\([\s\S]*?\n  \}\n\n/u,
  "",
);
await patchRegex(
  MMRCMS,
  "MMRCMS date parsing",
  /  private parseDate\(text: string\): Date \| undefined \{[\s\S]*?\n  \}/u,
  `  // "09 Oct 2024", read explicitly: JavaScriptCore's free-form Date parsing is
  // not something to rely on.
  private parseDate(text: string): Date | undefined {
    const t = text.trim();
    const m = t.match(/^(\\d{1,2}) ([A-Za-z]{3})[a-z]* (\\d{4})$/u);
    if (m) {
      const month = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
        .indexOf((m[2] ?? "").toLowerCase());
      if (month >= 0) return new Date(Number(m[3]), month, Number(m[1]));
    }
    const d = new Date(t);
    return t && !isNaN(d.getTime()) ? d : undefined;
  }`,
);
await patchExact(
  MMRCMS,
  "MMRCMS unused search paging limits",
  "  static readonly MAX_SEARCH_PAGES = 5;\n  static readonly SEARCH_PAGE_SIZE = 24;\n\n",
  "",
);
await patchRegex(
  MMRCMS,
  "MMRCMS unused autocomplete types",
  /interface MMRCMSSuggestion \{[\s\S]*?\ninterface MMRCMSSearchResult \{[\s\S]*?\n\}\n\n/u,
  "",
);

// A page answering 200 with something else (maintenance, a changed layout, HTML instead of
// JSON) was read as a series without chapters or a chapter without pages. Say so instead.
await patchExact(
  BATCAVE,
  "BatCave missing chapter list",
  "    if (!data) return [];\n",
  '    if (!data) throw new Error("BatCave: chapter list not found on the series page.");\n',
);
await patchExact(
  BATCAVE,
  "BatCave empty chapter",
  "      pages.push(this.absoluteUrl(trimmed));\n    }\n",
  '      pages.push(this.absoluteUrl(trimmed));\n    }\n    if (pages.length === 0) throw new Error("BatCave: no pages returned for this chapter.");\n',
);
await patchExact(
  MMRCMS,
  "MMRCMS empty chapter",
  "      if (url) pages.push(url);\n    });\n",
  [
    "      if (url) pages.push(url);",
    "    });",
    "    if (pages.length === 0) {",
    "      throw new Error(`${this.sourceName}: no pages found for this chapter.`);",
    "    }",
    "",
  ].join("\n"),
);

// Optional Network Gateway (docs/NETWORK_GATEWAY.md). Pages of batcave.biz go through
// `gateway.schedule`, which repeats the request natively on any gateway failure, so the
// Cloudflare banner below still applies. Images, the parsers and the native path are unchanged.
await patchExact(
  BATCAVE,
  "BatCave gateway import",
  'import { BatCaveSettingsForm } from "./settings";\n',
  'import { BatCaveSettingsForm } from "./settings";\nimport { SourceGateway } from "../common/networkGateway";\n',
);
await patchExact(
  BATCAVE,
  "BatCave gateway instance",
  'const BASE_URL = "https://batcave.biz";\n',
  'const BASE_URL = "https://batcave.biz";\n\n// Off and unconfigured by default: then every request takes the native path.\nconst gateway = new SourceGateway("batcave", ["batcave.biz"]);\n',
);
await patchExact(
  BATCAVE,
  "BatCave gateway request bypass",
  "  override async interceptRequest(request: Request): Promise<Request> {\n",
  "  override async interceptRequest(request: Request): Promise<Request> {\n    // The gateway call carries its own headers and never the site's.\n    if (gateway.isGatewayRequest(request)) return request;\n",
);
await patchExact(
  BATCAVE,
  "BatCave gateway response bypass",
  '  ): Promise<ArrayBuffer> {\n    if (response.headers?.["cf-mitigated"] === "challenge") {\n',
  '  ): Promise<ArrayBuffer> {\n    if (gateway.isGatewayRequest(request)) return data;\n    if (response.headers?.["cf-mitigated"] === "challenge") {\n',
);
await patchExact(
  BATCAVE,
  "BatCave gateway field",
  "export class BatCaveExtension implements BatCaveImplementation {\n",
  "export class BatCaveExtension implements BatCaveImplementation {\n  readonly gateway = gateway;\n",
);
await patchExact(
  BATCAVE,
  "BatCave gateway redirect handler",
  "    this.globalRateLimiter.registerInterceptor();\n  }\n",
  '    this.globalRateLimiter.registerInterceptor();\n    Application.setRedirectHandler(Application.Selector(gateway, "handleRedirect"));\n  }\n',
);
await patchExact(
  BATCAVE,
  "BatCave gateway settings",
  "    return new BatCaveSettingsForm();\n",
  "    return new BatCaveSettingsForm(gateway);\n",
);
{
  const source = await readFile(BATCAVE, "utf8");
  if (source.split("await Application.scheduleRequest(").length - 1 !== 3) {
    throw new Error("BatCave requests changed; review the gateway transport before building.");
  }
  await writeFile(
    BATCAVE,
    source.replaceAll("await Application.scheduleRequest(", "await gateway.schedule("),
  );
}

// Paperback shows the issue number itself, so "Batman (2025-) #14" has no title of its own,
// while "Batman (2025-) Annual 1" keeps "Annual 1". A missing volume or date stays missing
// instead of reading "Vol. 0" and "1 January 1970".
await patchExact(
  BATCAVE,
  "BatCave chapter fields",
  "        title: chap.title,\n        volume: 0,\n",
  "        title: this.chapterTitle(chap, seriesTitle),\n",
);
await patchExact(
  BATCAVE,
  "BatCave series title for chapters",
  "    const chapters: Chapter[] = [];\n    for (const chap of data.chapters ?? []) {\n",
  [
    '    const seriesTitle = $("header.page__header h1").first().text().trim();',
    "    const chapters: Chapter[] = [];",
    "    for (const chap of data.chapters ?? []) {",
    "",
  ].join("\n"),
);
await patchRegex(
  BATCAVE,
  "BatCave date parsing",
  / {2}private parseDate\(dateText: string \| undefined\): Date \{[\s\S]*?\n {2}\}\n/u,
  `  // "7.10.2026"
  private parseDate(dateText: string | undefined): Date | undefined {
    const m = dateText?.match(/(\\d{1,2})\\.(\\d{1,2})\\.(\\d{4})/u);
    return m ? new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1])) : undefined;
  }

  private chapterTitle(chapter: BatCaveChapter, seriesTitle: string): string {
    const title = chapter.title.trim();
    const own = seriesTitle && title.startsWith(seriesTitle) ? title.slice(seriesTitle.length) : title;
    const issue = own.trim().match(/^#\\s*(\\d+(?:\\.\\d+)?)(?:\\s+(.*))?$/u);
    return issue && Number(issue[1]) === chapter.posi ? (issue[2] ?? "") : own.trim();
  }
`,
);
await patchExact(BATCAVE, "BatCave artificial genre", '    genres.push("Comic");\n', "");
await patchExact(
  BATCAVE,
  "BatCave English Cloudflare notice",
  "Verifica Cloudflare già in corso. Completa il banner aperto e riprova.",
  "Cloudflare verification is already in progress. Complete the existing banner and retry.",
);

// Details and chapters come from the same page: one request serves both.
const FETCH_BODY = [
  "    const htmlStr = Application.arrayBufferToUTF8String(data);",
  "    const dom = htmlparser2.parseDocument(htmlStr);",
  "    return cheerio.load(dom);",
  "  }",
].join("\n");
const fetchBodyWithSeries = (seriesTitle, sourceName) =>
  [
    "    return Application.arrayBufferToUTF8String(data);",
    "  }",
    "",
    "  async fetchCheerio(request: Request): Promise<CheerioAPI> {",
    "    return cheerio.load(htmlparser2.parseDocument(await this.fetchHtml(request)));",
    "  }",
    "",
    "  private readonly seriesCache = new RequestCache<string>();",
    "",
    "  clearNetworkCache(): void {",
    "    this.seriesCache.clear();",
    "  }",
    "",
    "  private async fetchSeries(url: string): Promise<CheerioAPI> {",
    "    const load = async () => {",
    '      const html = await this.fetchHtml({ url, method: "GET" });',
    "      // Checked before caching: an error page answering 200 must not be kept.",
    `      if (!${seriesTitle}.test(html)) throw new Error(\`${sourceName}: series page not recognised.\`);`,
    "      return html;",
    "    };",
    "    return cheerio.load(htmlparser2.parseDocument(await this.seriesCache.get(url, 120, load)));",
    "  }",
  ].join("\n");
for (const [path, cacheModule, seriesTitle, sourceName] of [
  [BATCAVE, "../common/requestCache", String.raw`/<header[^>]*\bpage__header\b/u`, "BatCave"],
  [MMRCMS, "../../common/requestCache", String.raw`/<h1[^>]*\btext-2xl\b/u`, "${this.sourceName}"],
]) {
  await patchExact(
    path,
    "Comics request cache import",
    'import * as cheerio from "cheerio";\n',
    `import * as cheerio from "cheerio";\nimport { RequestCache } from "${cacheModule}";\n`,
  );
  await patchExact(
    path,
    "Comics page request",
    "  async fetchCheerio(request: Request): Promise<CheerioAPI> {\n",
    "  private async fetchHtml(request: Request): Promise<string> {\n",
  );
  await patchExact(
    path,
    "Comics page parsing",
    FETCH_BODY,
    fetchBodyWithSeries(seriesTitle, sourceName),
  );
}
for (const [path, label, address, request, url] of [
  [BATCAVE, "BatCave details", "const url = this.mangaUrl(mangaId);", "url", "url"],
  [BATCAVE, "BatCave chapters", "const url = this.mangaUrl(sourceManga.mangaId);", "url", "url"],
  [MMRCMS, "MMRCMS details", "const url = this.getMangaShareUrl(mangaId);", "url", "url"],
  [
    MMRCMS,
    "MMRCMS chapters",
    "const mangaUrl = this.getMangaShareUrl(sourceManga.mangaId);",
    "url: mangaUrl",
    "mangaUrl",
  ],
]) {
  await patchExact(
    path,
    `${label} request`,
    `    ${address}\n    const $ = await this.fetchCheerio({ ${request}, method: "GET" });\n`,
    `    ${address}\n    const $ = await this.fetchSeries(${url});\n`,
  );
}

// A Home page answering 200 without its cards is an error too, not an empty carousel.
await patchExact(
  BATCAVE,
  "BatCave empty Latest",
  '      const hasNextPage = $("li.pagination a[href]").length > 0;\n',
  '      if (items.length === 0 && page === 1) throw new Error("BatCave: Home not recognised.");\n' +
    '      const hasNextPage = $("li.pagination a[href]").length > 0;\n',
);
await patchExact(
  BATCAVE,
  "BatCave empty Home list",
  "    const hasNextPage = this.hasNextPage($);\n    return { items, metadata",
  '    if (items.length === 0 && page === 1) throw new Error("BatCave: Home not recognised.");\n' +
    "    const hasNextPage = this.hasNextPage($);\n    return { items, metadata",
);
await patchExact(
  MMRCMS,
  "MMRCMS empty Home list",
  "    return { items, metadata: undefined };\n",
  "    if (items.length === 0) throw new Error(`${this.sourceName}: Home not recognised.`);\n" +
    "    return { items, metadata: undefined };\n",
);

// Read Comics Online is the only MMRCMS source left and brings its own Home, sorting and
// settings (scripts/comics/): drop the template's unused versions and options.
await patchRegex(
  MMRCMS,
  "MMRCMS configuration",
  /export interface MMRCMSConfig \{[\s\S]*?\n\}\n\n/u,
  "",
);
await patchRegex(MMRCMS, "MMRCMS sort options", /const SORT_OPTIONS[\s\S]*?\n\];\n\n/u, "");
await patchRegex(
  MMRCMS,
  "MMRCMS constructor",
  / {2}readonly sourceName: string;[\s\S]*?(?= {2}requestManager: MMRCMSInterceptor;)/u,
  `  readonly sourceName = "Read Comics Online";

  get baseUrl(): string {
    return currentBaseUrl();
  }

`,
);
await patchRegex(
  MMRCMS,
  "MMRCMS request manager and settings",
  / {2}constructor\(config: MMRCMSConfig\) \{[\s\S]*?(?= {2}async initialise\(\))/u,
  "",
);
await patchExact(
  MMRCMS,
  "MMRCMS interceptor",
  "  requestManager: MMRCMSInterceptor;\n",
  '  requestManager = new MMRCMSInterceptor("main", () => this.baseUrl);\n',
);
await patchRegex(
  MMRCMS,
  "MMRCMS Home sections and session check",
  / {2}private async ensureCloudflareSession\(\)[\s\S]*?(?= {2}async getDiscoverSectionItems\()/u,
  `  abstract getSettingsForm(): Promise<Form>;
  abstract getDiscoverSections(): Promise<DiscoverSection[]>;
  abstract getSortingOptions(): Promise<SortingOption[]>;

`,
);
await patchRegex(
  MMRCMS,
  "MMRCMS sorting",
  / {2}\/\/ -+\n {2}\/\/ Sorting\n[\s\S]*?(?= {2}\/\/ -+\n {2}\/\/ Search\n)/u,
  "",
);
await patchExact(
  MMRCMS,
  "MMRCMS class",
  "export class MMRCMSExtension implements MMRCMSImplementation {\n" +
    "  private cloudflareSessionReady = false;\n" +
    "  private cloudflareSessionCheck?: Promise<void>;\n",
  "export abstract class MMRCMSExtension implements MMRCMSImplementation {\n",
);
await patchExact(
  MMRCMS,
  "MMRCMS session state",
  "    this.cloudflareSessionReady = true;\n    this.cloudflareSessionCheck = undefined;\n",
  "",
);
await patchRegex(MMRCMS, "MMRCMS JSON requests", /\n {2}async fetchJson<T>[\s\S]*?\n {2}\}\n/u, "");
await patchExact(
  MMRCMS,
  "MMRCMS settings import",
  'import { getBaseUrlOverride, MMRCMSSettingsForm } from "./settings";\n',
  'import { currentBaseUrl } from "./settings";\n',
);
await patchExact(MMRCMS, "MMRCMS content rating", "this.contentRating", "ContentRating.EVERYONE");
await patchExact(MMRCMS, "MMRCMS language", "this.langCode", '"🇬🇧"');
await patchExact(MMRCMS, "MMRCMS unused import", "  DiscoverSectionType,\n", "");

console.log("Finalized Comics: Tascabile UI, fixes and HTTP error handling.");
