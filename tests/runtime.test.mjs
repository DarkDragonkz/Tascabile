// Behaviour under Paperback's own Node runtime (@paperback/runtime-polyfills): the real
// extensions, their interceptors and the request pipeline, with the network stubbed.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { after, beforeEach, test } from "node:test";
import { pathToFileURL } from "node:url";

import { ApplicationPolyfill } from "@paperback/runtime-polyfills";
import { build } from "rolldown";

const SOURCES = {
  MangaWorld: "https://www.mangaworld.me/",
  GTOTheGreatSite: "https://reader.gtothegreatsite.net/api/comics",
  HastaTeam: "https://reader.hastateam.com/api/comics",
  HastaTeamDDT: "https://ddt.hastateam.com/api/comics",
  LupiTeam: "https://lupiteam.net/api/comics",
  PhoenixScans: "https://www.phoenixscans.com/api/comics",
  TuttoAnimeManga: "https://tuttoanimemanga.net/api/comics",
  JuinJutsu: "https://www.juinjutsureader.ovh/api/reader/comics/per_page/100/page/1",
  ShinobiScans: "https://shinobiscans.com/manga/",
  AnimeShinigami: "https://www.animeshinigami.com/manga/",
  Batcave: "https://batcave.biz/",
  ReadComicsOnline: "https://readcomicsonline.ru/",
};
const available = Object.keys(SOURCES).filter((name) => existsSync(`src/${name}/main.ts`));

await mkdir("node_modules/.cache", { recursive: true });
const directory = await mkdtemp(resolve("node_modules/.cache/tascabile-runtime-"));
after(() => rm(directory, { recursive: true, force: true }));
// One Application for the module-level construction of every source; each test then
// installs a fresh runtime, as Paperback gives every extension its own.
globalThis.Application = ApplicationPolyfill();
await build({
  input: Object.fromEntries(available.map((name) => [name, `src/${name}/main.ts`])),
  external: ["@paperback/types", "@paperback/runtime-polyfills"],
  output: { dir: directory, format: "esm", entryFileNames: "[name].mjs" },
  logLevel: "silent",
});
const sources = Object.fromEntries(
  await Promise.all(
    available.map(async (name) => [
      name,
      (await import(pathToFileURL(`${directory}/${name}.mjs`).href))[name],
    ]),
  ),
);

/** Network stub: `handler(url, sentHeaders)` returns { status, body, headers?, url? }. */
let handler;
const fetched = [];
globalThis.fetch = async (input, init) => {
  // The polyfill always passes the URL as a string and headers as a plain object.
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  // `Headers` lowercases names: "cookie", "user-agent".
  const sent = Object.fromEntries(new Headers(init?.headers));
  fetched.push({ url, headers: sent, method: init?.method, body: init?.body });
  const { status = 200, body = "", headers = {}, url: finalUrl } = await handler(url, sent);
  const response = new Response(body, { status, headers });
  Object.defineProperty(response, "url", { value: finalUrl ?? url });
  return response;
};

let sleeps;
async function install(source, registerRedirectHandler) {
  globalThis.Application = ApplicationPolyfill();
  if (registerRedirectHandler) Application.setRedirectHandler = registerRedirectHandler;
  sleeps = [];
  // The rate limiter pauses through Application.sleep: record the pause instead of waiting.
  Application.sleep = async (seconds) => {
    sleeps.push(seconds);
  };
  await source.initialise();
}

beforeEach(() => {
  fetched.length = 0;
  handler = () => ({ status: 200, body: "{}" });
});

const limiterOf = (source) =>
  source.mainRateLimiter ?? source.rateLimiter ?? source.globalRateLimiter;
const interceptorOf = (source) => source.mainInterceptor ?? source.requestManager;

for (const name of available) {
  await test(`${name}: limiter and main interceptor both see every request`, async () => {
    const source = sources[name];
    const spied = { limiter: limiterOf(source), interceptor: interceptorOf(source) };
    assert.ok(spied.limiter && spied.interceptor, "the source has both interceptors");
    assert.notEqual(spied.limiter.id, spied.interceptor.id);
    const calls = { limiter: 0, interceptor: 0 };
    for (const [role, target] of Object.entries(spied)) {
      const original = target.interceptRequest.bind(target);
      target.interceptRequest = async (request) => {
        calls[role]++;
        return original(request);
      };
    }
    try {
      await install(source);
      const requests = Array.from({ length: 8 }, (_, index) =>
        Application.scheduleRequest({ url: `${SOURCES[name]}?probe=${index}`, method: "GET" }),
      );
      await Promise.allSettled(requests);
      // Paperback keeps one interceptor per ID: MangaWorld and the six fansub readers
      // used to register both under one ID, so one of the two never ran.
      assert.deepEqual(calls, { limiter: 8, interceptor: 8 });
      assert.ok(sleeps.length > 0, "eight requests in a burst must schedule a pause");
    } finally {
      for (const target of Object.values(spied)) delete target.interceptRequest;
    }
  });
}

const CHALLENGE = {
  status: 403,
  headers: { "cf-mitigated": "challenge", "content-type": "text/html" },
  body: "<!DOCTYPE html><html><head><title>Just a moment...</title></head></html>",
};
const catalog = (...comics) => ({
  status: 200,
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ comics }),
});
const COMIC = (title, slug = title.toLowerCase().replace(/\W+/gu, "-")) => ({
  title,
  slug,
  thumbnail: `https://example.test/${slug}.jpg`,
  adult: 0,
  author: "Autore",
  alt_titles: [],
  last_chapter: { url: `/read/${slug}/it/ch/1`, chapter: 1, published_on: "2026-10-01" },
});

const fansub = (name) => ({ skip: !sources[name] && `${name} missing` });

await test(
  "fansub: a Cloudflare challenge opens one banner, then the clearance is reused",
  fansub("HastaTeam"),
  async () => {
    const hasta = sources.HastaTeam;
    await install(hasta);
    const userAgent = await Application.getDefaultUserAgent();
    handler = (url, sent) =>
      /cf_clearance=ok/u.test(sent.cookie ?? "") ? catalog(COMIC("Gintama")) : CHALLENGE;

    const section = { id: "hasta_latest" };
    const first = await hasta.getDiscoverSectionItems(section, undefined).catch((error) => error);
    assert.equal(first.type, "cloudflareError");
    assert.equal(first.resolutionRequest.url, "https://reader.hastateam.com/");
    assert.equal(first.resolutionRequest.headers["User-Agent"], userAgent);

    // A second section loading at the same time must not open another banner.
    await assert.rejects(hasta.getDiscoverSectionItems(section, undefined), (error) => {
      assert.notEqual(error.type, "cloudflareError");
      assert.match(error.message, /già in corso/u);
      return true;
    });

    await hasta.cloudflareBypassCompleted(
      first.resolutionRequest,
      [{ name: "cf_clearance", value: "ok", domain: ".hastateam.com", path: "/" }],
      {},
    );
    const { items } = await hasta.getDiscoverSectionItems(section, undefined);
    assert.equal(items.length, 1);
    const last = fetched.at(-1);
    assert.match(last.headers.cookie, /cf_clearance=ok/u);
    // Same User-Agent as the check: Cloudflare ties the clearance to it.
    assert.equal(last.headers["user-agent"], userAgent);
  },
);

await test(
  "fansub: ordinary HTTP errors stay errors, never challenges or empty lists",
  fansub("LupiTeam"),
  async () => {
    const lupi = sources.LupiTeam;
    await install(lupi);
    for (const status of [403, 429, 500]) {
      handler = () => ({ status, body: "<html><title>Error</title></html>" });
      await assert.rejects(
        lupi.getDiscoverSectionItems({ id: "lupi_latest" }, undefined),
        (error) => {
          assert.notEqual(error.type, "cloudflareError");
          assert.match(error.message, new RegExp(`HTTP ${status}`, "u"));
          return true;
        },
      );
    }
    // A 200 HTML page instead of JSON is a readable error, not an empty catalogue.
    handler = () => ({ status: 200, body: "<!DOCTYPE html><p>Manutenzione</p>" });
    lupi.clearNetworkCache();
    await assert.rejects(lupi.getDiscoverSectionItems({ id: "lupi_latest" }, undefined), {
      name: "FansubResponseError",
      message: /pagina HTML/u,
    });
    // That answer is not cached: the next attempt asks the site again.
    handler = () => catalog(COMIC("Berserk"));
    const { items } = await lupi.getDiscoverSectionItems({ id: "lupi_archive" }, undefined);
    assert.deepEqual(
      items.map(({ title }) => title),
      ["Berserk"],
    );
    // A challenged image does not open the banner (only API calls do).
    handler = () => CHALLENGE;
    const [response] = await Application.scheduleRequest({
      url: "https://lupiteam.net/storage/cover.jpg",
      method: "GET",
    });
    assert.equal(response.status, 403);
  },
);

await test(
  "fansub search: the catalogue answers every query, no masked failures",
  fansub("TuttoAnimeManga"),
  async () => {
    const tam = sources.TuttoAnimeManga;
    await install(tam);
    const comics = [
      COMIC("1/2 Principe", "12_principe"),
      COMIC("100% Pascal-sensei"),
      COMIC("Bleach"),
    ];
    handler = () => catalog(...comics);

    const prince = await tam.getSearchResults(
      { title: "1/2 Principe", metadata: {} },
      undefined,
      undefined,
    );
    assert.deepEqual(
      prince.items.map((item) => item.mangaId),
      ["12_principe"],
    );
    // Short, encoded and author queries all work on the same catalogue request.
    const titles = async (title, searchMeta) =>
      (await tam.getSearchResults({ title, metadata: { searchMeta } })).items.map(
        (item) => item.title,
      );
    assert.deepEqual(await titles("100%"), ["100% Pascal-sensei"]);
    assert.deepEqual(await titles("bl"), ["Bleach"]);
    assert.equal((await titles("autore")).length, 3);
    // Metadata saved by earlier versions keeps its meaning.
    assert.deepEqual(await titles("", { sort: ["title_desc"], focus: ["classics"] }), ["Bleach"]);
    assert.deepEqual(await titles("", { sort: ["title_asc"], focus: ["all"] }), [
      "1/2 Principe",
      "100% Pascal-sensei",
      "Bleach",
    ]);
    assert.deepEqual(
      fetched.map((request) => request.url),
      ["https://tuttoanimemanga.net/api/comics"],
    );

    // A failing catalogue is reported instead of "no results".
    tam.clearNetworkCache();
    handler = () => ({ status: 500, body: "" });
    await assert.rejects(
      tam.getSearchResults({ title: "1/2", metadata: {} }, undefined, undefined),
      /HTTP 500/u,
    );
  },
);

/** Section IDs, saved switches and search options: changing one loses the users' choices. */
const FANSUB_CONTRACT = {
  GTOTheGreatSite: {
    sections: ["gto_latest", "gto_universe", "gto_other"],
    switches: ["gto.ui.showUniverse", "gto.ui.showOtherProjects", "gto.ui.hideAdult"],
    search: { focus: ["all", "gto", "other"] },
  },
  LupiTeam: {
    sections: ["lupi_latest", "lupi_flagships", "lupi_archive"],
    switches: ["lupi.ui.showFlagships", "lupi.ui.showArchive", "lupi.ui.hideAdult"],
    search: { focus: ["all", "flagship", "other"] },
  },
  PhoenixScans: {
    sections: ["phoenix_latest", "phoenix_fresh", "phoenix_catalog"],
    switches: [
      "phoenix.ui.showFresh",
      "phoenix.ui.showCatalog",
      "phoenix.ui.showAdultSection",
      "phoenix.ui.hideAdult",
    ],
    search: { freshness: ["all", "fresh", "older"], audience: ["all", "safe", "adult"] },
  },
  TuttoAnimeManga: {
    sections: ["tam_latest", "tam_classics", "tam_archive"],
    switches: ["tam.ui.showClassics", "tam.ui.showArchive", "tam.ui.hideAdult"],
    search: { focus: ["all", "recent", "classics", "archive"] },
  },
  HastaTeam: {
    sections: ["hasta_latest", "hasta_current", "hasta_archive"],
    switches: ["hasta.ui.showCurrent", "hasta.ui.showArchive", "hasta.ui.hideAdult"],
    search: { activity: ["all", "current", "archive"], audience: ["all", "safe", "adult"] },
  },
  HastaTeamDDT: {
    sections: ["ddt_recent", "ddt_library"],
    switches: ["ddt.ui.showLibrary", "ddt.ui.hideAdult"],
    search: { period: ["all", "recent", "historical"] },
    sort: "title_asc",
  },
};

for (const [name, expected] of Object.entries(FANSUB_CONTRACT)) {
  await test(`${name}: section IDs, preferences and search options stay the same`, async () => {
    const source = sources[name];
    await install(source);
    const ids = async () => (await source.getDiscoverSections()).map(({ id }) => id);
    assert.deepEqual(await ids(), expected.sections);

    // Every switch writes its own key; all off leaves only the fixed first section.
    const form = await source.getSettingsForm();
    const rows = () => form.getSections().flatMap((section) => section.items);
    const written = [];
    const setState = Application.setState;
    Application.setState = (value, key) => {
      written.push(key);
      setState(value, key);
    };
    for (const row of rows().filter((item) => typeof item.value === "boolean")) {
      await Application.SelectorRegistry.selector(row.onValueChange)(!row.value);
      assert.equal(rows().find(({ id }) => id === row.id).value, !row.value);
    }
    assert.deepEqual(written, expected.switches);
    assert.deepEqual(await ids(), expected.sections.slice(0, 1));

    const search = await source.getAdvancedSearchForm({ title: "", metadata: {} });
    const choices = () => search.getSections().flatMap((section) => section.items);
    assert.deepEqual(
      Object.fromEntries(
        choices().map((row) => [row.id, row.form.params.options.map(({ id }) => id)]),
      ),
      { ...expected.search, sort: ["recent", "title_asc", "title_desc", "author"] },
    );
    const defaults = Object.keys(expected.search).map((id) => [id, ["all"]]);
    const searchMeta = { ...Object.fromEntries(defaults), sort: [expected.sort ?? "recent"] };
    assert.deepEqual(search.getSearchQueryMetadata(), { searchMeta });
    const sort = choices().find(({ id }) => id === "sort");
    await Application.SelectorRegistry.selector(sort.form.params.onValueChange)(["author"]);
    assert.deepEqual(search.getSearchQueryMetadata().searchMeta.sort, ["author"]);
    // A saved search reopens with its own choices.
    const reopened = await source.getAdvancedSearchForm({
      title: "",
      metadata: { searchMeta: { ...searchMeta, sort: ["title_desc"] } },
    });
    assert.deepEqual(reopened.getSearchQueryMetadata().searchMeta.sort, ["title_desc"]);
  });
}

await test("fansub Home: section filters, adult series and the share link", async () => {
  const phoenix = sources.PhoenixScans;
  await install(phoenix);
  phoenix.clearNetworkCache();
  const daysAgo = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
  const comic = (title, days, adult = 0) => ({
    ...COMIC(title),
    adult,
    last_chapter: { url: `/read/${title}`, chapter: 1, published_on: daysAgo(days) },
  });
  handler = () =>
    catalog(comic("Vecchia", 400), comic("Nuova", 3), comic("Adulta", 5, 1), {
      ...COMIC("Attesa"),
      last_chapter: null,
    });
  const titles = async (id) =>
    (await phoenix.getDiscoverSectionItems({ id })).items.map((item) => item.title);
  assert.deepEqual(await titles("phoenix_latest"), ["Nuova", "Adulta", "Vecchia"]);
  assert.deepEqual(await titles("phoenix_fresh"), ["Nuova", "Adulta"]);
  assert.deepEqual(await titles("phoenix_catalog"), ["Adulta", "Attesa", "Nuova", "Vecchia"]);
  assert.deepEqual(await titles("phoenix_adult"), ["Adulta"]);

  Application.setState(true, "phoenix.ui.showAdultSection");
  assert.equal((await phoenix.getDiscoverSections()).at(-1).id, "phoenix_adult");
  Application.setState(true, "phoenix.ui.hideAdult");
  assert.equal((await phoenix.getDiscoverSections()).at(-1).id, "phoenix_catalog");
  assert.deepEqual(await titles("phoenix_fresh"), ["Nuova"]);

  // The API gives the series page as a path: the shared link needs the site in front.
  handler = () => ({
    status: 200,
    body: JSON.stringify({ comic: { title: "Nuova", url: "/comics/nuova", chapters: [] } }),
  });
  const { mangaInfo } = await phoenix.getMangaDetails("nuova");
  assert.equal(mangaInfo.shareUrl, "https://www.phoenixscans.com/comics/nuova");
});

await test(
  "fansub chapters keep the API order through sortingIndex; IDs stay the URLs",
  fansub("PhoenixScans"),
  async () => {
    const phoenix = sources.PhoenixScans;
    await install(phoenix);
    const chapter = (number, sub) => ({
      url: `/read/serie/it/ch/${number}${sub ? `/sub/${sub}` : ""}`,
      chapter: number,
      subchapter: sub,
      title: "",
      full_title: "",
      volume: null,
      language: "it",
      teams: [{ name: "Phoenix" }],
      published_on: "2026-10-01T00:00:00Z",
    });
    // Newest first, by chapter and part, as the live API lists them (8/2, 8/1, 8, 7…).
    const api = [
      chapter(24, 10),
      chapter(24, 2),
      chapter(24, 1),
      chapter(24, null),
      chapter(23, null),
    ];
    handler = () => ({
      status: 200,
      body: JSON.stringify({ comic: { title: "Serie", slug: "serie", chapters: api } }),
    });
    const chapters = await phoenix.getChapters({ mangaId: "serie", mangaInfo: {} });
    assert.deepEqual(
      chapters.map((item) => item.chapterId),
      api.map((item) => item.url),
    );
    assert.deepEqual(
      chapters.map((item) => item.sortingIndex),
      [5, 4, 3, 2, 1],
    );
    assert.deepEqual(
      chapters.map((item) => item.chapNum),
      [24, 24.2, 24.1, 24, 23],
    );
    assert.equal(chapters[0].title, "Parte 10");
    // Requests go straight to the canonical host, without the 301 from phoenixscans.com.
    assert.ok(fetched.every((request) => request.url.startsWith("https://www.phoenixscans.com/")));
  },
);

await test(
  "Madara: a failed chapter list is an error, not a series without chapters",
  { skip: !sources.ShinobiScans && "ShinobiScans missing" },
  async () => {
    const shinobi = sources.ShinobiScans;
    const page = "<html><h1>Serie</h1></html>";
    const embedded =
      '<ul><li class="wp-manga-chapter"><a href="https://shinobiscans.com/manga/serie/capitolo-1/">Capitolo 1</a></li></ul>';
    const chapters = (mangaId) => shinobi.getChapters({ mangaId, mangaInfo: {} });
    const answer = (ajax, body) => (url) =>
      url.endsWith("/ajax/chapters/") ? ajax : { status: 200, body };
    await install(shinobi);

    handler = answer({ status: 500 }, page);
    await assert.rejects(chapters("rotta"), /elenco dei capitoli non disponibile \(HTTP 500\)/u);
    // The failure is not cached: the next attempt reads the list.
    handler = answer({ status: 200, body: embedded }, page);
    assert.equal((await chapters("rotta")).length, 1);

    handler = answer({ status: 500 }, embedded);
    assert.equal((await chapters("vecchia")).length, 1, "chapters embedded in the page still work");
    handler = answer({ status: 200, body: "" }, page);
    assert.deepEqual(await chapters("vuota"), [], "a series may have no chapters yet");

    // Shinobi's firewall, answered to too many requests (22 December 2026).
    handler = () => ({ status: 503, body: "<p>Generated by Wordfence</p>" });
    await assert.rejects(chapters("bloccata"), /bloccato temporaneamente la tua connessione/u);
  },
);

await test(
  "MangaWorld: headers follow the site on any of its domains, and nowhere else",
  { skip: !sources.MangaWorld && "MangaWorld missing" },
  async () => {
    await install(sources.MangaWorld);
    const headersFor = async (url) => {
      await Application.scheduleRequest({ url, method: "GET" });
      return fetched.at(-1).headers;
    };
    for (const url of ["https://www.mangaworld.me", "https://www.mangaworld.me/archive"]) {
      const page = await headersFor(url);
      assert.match(page.accept, /^text\/html/u);
      assert.equal(page.referer, "https://www.mangaworld.me/");
    }
    for (const url of [
      "https://cdn.mangaworld.me/chapters/a/1.jpg",
      "https://cdn.mangaworld.mx/mangas/a.jpg",
      "https://www.mangaworld.me/thumbs/card/mangas/a.jpg",
    ]) {
      const image = await headersFor(url);
      assert.match(image.accept, /^image\//u);
      assert.equal(image.referer, "https://www.mangaworld.me/");
      assert.equal(image["user-agent"], await Application.getDefaultUserAgent());
    }
    const other = await headersFor("https://www.mangaworldadult.org/a.jpg");
    assert.equal(other.referer, undefined);
  },
);

await test(
  "MangaWorld: settings and search sorting survive a site that is down",
  { skip: !sources.MangaWorld && "MangaWorld missing" },
  async () => {
    const world = sources.MangaWorld;
    await install(world);
    world.requestManager.clearCache();
    handler = () => ({ status: 503, body: "" });

    // No saved filters: the connection check and "Aggiorna filtri" must stay reachable.
    const empty = (await world.getSettingsForm()).getSections()[0];
    assert.ok(empty.items.some(({ id }) => id === "maintenance_settings"));
    assert.match(empty.footer, /filtri/iu);
    assert.deepEqual(await world.getSortingOptions(), []);

    // Filters saved eight days ago are better than none.
    for (const key of [".genres", ".type", ".status", ".sort", ".year"]) {
      Application.setState(JSON.stringify([{ id: "a", value: key }]), key);
    }
    Application.setState(String(Date.now() / 1000 - 8 * 86_400), "last-filter-fetch-2");
    assert.equal((await world.getSettingsForm()).getSections()[0].footer, undefined);
    assert.deepEqual(await world.getSortingOptions(), [{ id: "a", label: ".sort" }]);
  },
);

/** Flips every switch of a form, page by page, and returns the preferences written. */
async function flipSwitches(form) {
  const written = [];
  const setState = Application.setState;
  Application.setState = (value, key) => {
    written.push([key, value]);
    setState(value, key);
  };
  const rows = () => form.getSections().flatMap((section) => section.items);
  for (const { id } of rows().filter((item) => typeof item.value === "boolean")) {
    const row = rows().find((item) => item.id === id);
    await Application.SelectorRegistry.selector(row.onValueChange)(!row.value);
    assert.equal(rows().find((item) => item.id === id).value, !row.value);
  }
  Application.setState = setState;
  return Object.fromEntries(written);
}

await test(
  "MangaWorld: the settings keep their preference keys and defaults",
  { skip: !sources.MangaWorld && "MangaWorld missing" },
  async () => {
    const world = sources.MangaWorld;
    await install(world);
    for (const key of [".genres", ".type", ".status", ".sort", ".year"]) {
      Application.setState(JSON.stringify([{ id: "a", value: "A" }]), key);
    }
    Application.setState(String(Date.now() / 1000), "last-filter-fetch-2");
    const pages = Object.fromEntries(
      (await world.getSettingsForm()).getSections()[0].items.map(({ id, form }) => [id, form]),
    );
    const ids = async () => (await world.getDiscoverSections()).map(({ id }) => id);
    const row = (page, id) =>
      pages[page]
        .getSections()
        .flatMap((section) => section.items)
        .find((item) => item.id === id);

    for (const [page, key, max] of [
      ["home_settings", "fav_tags_new", 1],
      ["search_settings", "def_type", 1],
      ["content_settings", "hide_type", 1],
    ]) {
      const { params } = row(page, key).form;
      assert.equal(params.maxItemCount, max);
      await Application.SelectorRegistry.selector(params.onValueChange)(["a"]);
      assert.deepEqual(Application.getState(key), ["a"]);
      assert.deepEqual(row(page, key).form.params.value, ["a"]);
    }
    assert.deepEqual(await ids(), [
      "popular_section",
      "updated_section",
      "new_fav_type_section",
      "new_manga_section",
      "mese_section",
      "type_section",
      "genre_section",
    ]);
    assert.deepEqual(await flipSwitches(pages.home_settings), {
      popular_section_enabled: false,
      update_section_enabled: false,
      fav_section_enabled: false,
      new_section_enabled: false,
      mese_section_enabled: false,
      most_read_section_enabled: true,
      type_section_enabled: false,
      genre_section_enabled: false,
    });
    assert.deepEqual(await ids(), ["most_read_section"]);
    // Without "Per te" its genres are hidden; a hidden genre leaves the favourites too.
    assert.equal(row("home_settings", "fav_tags_new").isHidden, true);
  },
);

const COMICS_HOME = {
  Batcave: {
    sections: ["latest", "top_rated", "most_read", "recently_added"],
    preferences: [
      "batcave.ui.latest",
      "batcave.ui.topRated",
      "batcave.ui.mostRead",
      "batcave.ui.recentlyAdded",
    ],
  },
  ReadComicsOnline: {
    sections: ["latest_section", "popular_section"],
    preferences: ["readComicsOnline.ui.latest", "readComicsOnline.ui.popular"],
  },
};

for (const [name, { sections, preferences }] of Object.entries(COMICS_HOME)) {
  await test(
    `${name}: Home sections, preferences and reset`,
    { skip: !sources[name] && `${name} missing` },
    async () => {
      const source = sources[name];
      await install(source);
      const ids = async () => (await source.getDiscoverSections()).map(({ id }) => id);
      assert.deepEqual(await ids(), sections);
      const form = await source.getSettingsForm();
      const written = await flipSwitches(form);
      delete written["tascabile.networkGateway.enabled"];
      assert.deepEqual(written, Object.fromEntries(preferences.map((key) => [key, false])));
      assert.deepEqual(await ids(), []);
      const reset = form.getSections()[0].items.find(({ id }) => id === "reset_home");
      await Application.SelectorRegistry.selector(reset.onSelect)();
      assert.deepEqual(await ids(), sections);
      source.gateway?.reset();
    },
  );
}

await test(
  "AnimeShinigami: a Home without series is an error, a missing genre list is asked again",
  { skip: !sources.AnimeShinigami && "AnimeShinigami missing" },
  async () => {
    const source = sources.AnimeShinigami;
    await install(source);
    handler = () => ({ body: "<html><p>Manutenzione</p></html>" });
    const { id } = (await source.getDiscoverSections())[2];
    await assert.rejects(source.getDiscoverSectionItems({ id }, undefined), /non riconosciuto/u);
    const filterRows = async () =>
      (await source.getAdvancedSearchForm({ title: "", metadata: {} })).getSections()[0].items;
    assert.deepEqual(
      (await filterRows()).map((row) => row.id),
      ["status"],
    );
    handler = () => ({
      body: '<input type="checkbox" name="genre[]" id="g" value="azione"><label for="g">Azione (3)</label>',
    });
    const [genres] = await filterRows();
    assert.deepEqual(genres.form.params.options, [{ id: "azione", title: "Azione" }]);
    // Once read, the list is remembered.
    const requests = fetched.length;
    await filterRows();
    assert.equal(fetched.length, requests);
  },
);

const GATEWAY_ORIGIN = "https://gateway.example.test";
const GATEWAY_TOKEN = "1".repeat(64);
const NATIVE_JUIN_CATALOG = "https://www.juinjutsureader.ovh/api/reader/comics/per_page/100/page/";
const JUIN_CATALOG_SECTION = { id: "juinjutsu_catalog" };
const juinCatalog = (stub) => catalog(...(stub ? [{ id: 1, stub, name: stub }] : []));

async function installJuinGateway() {
  const source = sources.JuinJutsu;
  await install(source);
  source.gateway.reset();
  source.clearNetworkCache();
  const rateSleep = Application.sleep;
  Application.sleep = (seconds) => (seconds > 1 ? new Promise(() => {}) : rateSleep(seconds));
  return source;
}

function gatewayRow(form, id) {
  return form
    .getSections()
    .flatMap((section) => section.items)
    .find((row) => row.id === id);
}

function rowAction(form, id, event, ...args) {
  return Application.SelectorRegistry.selector(gatewayRow(form, id)[event])(...args);
}

await test("Juin Gateway conserva la porta HTTPS dedicata, normalizza 443 e rifiuta i percorsi", async () => {
  const source = await installJuinGateway();
  const form = await source.getSettingsForm();
  const connection = gatewayRow(form, "gateway_connection").form;
  const setOrigin = (value) => rowAction(connection, "gateway_origin", "onValueChange", value);
  const setToken = () => rowAction(connection, "gateway_token", "onValueChange", GATEWAY_TOKEN);
  const stored = () => Application.getSecureState("tascabile.networkGateway.connection");

  await setOrigin("https://example.ddns.net:8445");
  await setToken();
  await connection.formDidSubmit();
  assert.equal(stored().origin, "https://example.ddns.net:8445");

  await setOrigin("https://example.ddns.net:443");
  await setToken();
  await connection.formDidSubmit();
  assert.equal(stored().origin, "https://example.ddns.net");

  await setOrigin("https://example.ddns.net/tascabile");
  await assert.rejects(connection.formDidSubmit(), {
    message:
      "Inserisci un indirizzo HTTPS, anche con porta (es. https://example.ddns.net:8445), senza percorso.",
  });
  assert.equal(stored().origin, "https://example.ddns.net");
  assert.equal(fetched.length, 0);
});

await test("Juin Gateway con stato vuoto usa gli endpoint nativi per Home, ricerca, scheda e reader", async () => {
  const source = sources.JuinJutsu;
  await install(source);
  source.clearNetworkCache();
  const form = await source.getSettingsForm();
  assert.equal(Application.getState("tascabile.networkGateway.enabled"), undefined);
  assert.equal(Application.getSecureState("tascabile.networkGateway.connection"), undefined);
  assert.equal(gatewayRow(form, "gateway_enabled").value, false);
  assert.equal(
    form.getSections().find(({ id }) => id === "tascabile_network_gateway").header,
    "Avanzate – Network Gateway (opzionale)",
  );
  assert.equal(gatewayRow(form, "gateway_info").title, "Spento per impostazione predefinita.");

  const api = `${new URL(NATIVE_JUIN_CATALOG).origin}/api/reader`;
  const latestUrl = `${api}/chapters/orderby/desc_created/per_page/30`;
  const detailUrl = `${api}/comic/stub/choujin-x`;
  const bodies = new Map(
    await Promise.all(
      [
        [latestUrl, "latest-chapters"],
        [`${NATIVE_JUIN_CATALOG}1`, "comics-page-1"],
        [detailUrl, "comic-choujin-x"],
      ].map(async ([url, name]) => [
        url,
        await readFile(`fixtures/juinjutsu/${name}.json`, "utf8"),
      ]),
    ),
  );
  handler = (url, headers) => {
    assert.equal(headers.authorization, undefined);
    assert.ok(bodies.has(url), `Unexpected request: ${url}`);
    return { ...juinCatalog(), body: bodies.get(url) };
  };

  for (const section of await source.getDiscoverSections()) {
    assert.ok((await source.getDiscoverSectionItems(section)).items.length > 0, section.id);
  }
  const search = await source.getSearchResults({ title: "coppelion" });
  assert.deepEqual(
    search.items.map(({ mangaId }) => mangaId),
    ["coppelion"],
  );
  const series = await source.getMangaDetails("choujin-x");
  assert.equal(series.mangaInfo.primaryTitle, "Choujin X");
  const [chapter] = await source.getChapters(series);
  const pagesUrl = `${api}/chapter/id/${chapter.chapterId}`;
  bodies.set(pagesUrl, await readFile("fixtures/juinjutsu/chapter-pages.json", "utf8"));
  assert.equal((await source.getChapterDetails(chapter)).pages.length, 21);
  assert.deepEqual(new Set(fetched.map(({ url }) => url)), new Set(bodies.keys()));
});

await test("Juin Gateway spento restituisce intatto il redirect nativo al gestore registrato", async () => {
  const source = sources.JuinJutsu;
  let registered;
  await install(source, (selector) => {
    registered = selector;
  });
  assert.equal(source.gateway.enabled, false);
  assert.ok(registered);
  const redirect = Application.SelectorRegistry.selector(registered);
  const proposed = {
    url: `${NATIVE_JUIN_CATALOG}2`,
    method: "GET",
    headers: { accept: "application/json" },
  };
  const response = {
    url: `${NATIVE_JUIN_CATALOG}1`,
    status: 302,
    headers: { location: proposed.url },
    cookies: [],
  };
  assert.equal(await redirect(proposed, response), proposed);
});

await test("Juin Gateway starts natively and saves credentials only through a submitted secure form", async () => {
  const source = await installJuinGateway();
  const form = await source.getSettingsForm();
  handler = (url) => juinCatalog(url === `${NATIVE_JUIN_CATALOG}1` ? "native" : undefined);
  assert.equal(gatewayRow(form, "gateway_enabled").value, false);
  assert.equal(
    (await source.getDiscoverSectionItems(JUIN_CATALOG_SECTION)).items[0].mangaId,
    "native",
  );
  assert.ok(
    fetched.every(
      ({ url, headers }) => url.startsWith(NATIVE_JUIN_CATALOG) && !headers.authorization,
    ),
  );

  const connection = gatewayRow(form, "gateway_connection").form;
  assert.equal(connection.requiresExplicitSubmission, true);
  assert.equal(gatewayRow(connection, "gateway_token").isSecureEntry, true);
  await rowAction(connection, "gateway_origin", "onValueChange", "http://gateway.example.test");
  await rowAction(connection, "gateway_token", "onValueChange", GATEWAY_TOKEN);
  await assert.rejects(connection.formDidSubmit(), /HTTPS/u);
  assert.equal(source.gateway.hasToken, false);
  await rowAction(connection, "gateway_origin", "onValueChange", `${GATEWAY_ORIGIN}/`);
  await connection.formDidSubmit();
  assert.equal(source.gateway.origin, GATEWAY_ORIGIN);
  assert.equal(source.gateway.hasToken, true);
  assert.equal(Application.getState("tascabile.networkGateway.connection"), undefined);
  assert.deepEqual(Application.getSecureState("tascabile.networkGateway.connection"), {
    origin: GATEWAY_ORIGIN,
    token: GATEWAY_TOKEN,
  });
  assert.equal(gatewayRow(gatewayRow(form, "gateway_connection").form, "gateway_token").value, "");

  handler = () => ({ ...juinCatalog(), body: '{"ok":true,"catalogEnabled":true}' });
  await rowAction(form, "gateway_check", "onSelect");
  assert.match(gatewayRow(form, "gateway_status").subtitle, /catalogo configurato/u);
  assert.equal(fetched.at(-1).headers.authorization, `Bearer ${GATEWAY_TOKEN}`);
  assert.equal(gatewayRow(form, "gateway_enabled").value, false);

  const reopened = await source.getSettingsForm();
  assert.match(gatewayRow(reopened, "gateway_connection").subtitle, /Token salvato/u);
  await rowAction(reopened, "gateway_reset", "onSelect");
  assert.equal(source.gateway.hasToken, false);
  assert.equal(source.gateway.origin, "");
  assert.equal(source.gateway.enabled, false);
});

await test("Juin Gateway coalesces catalogue and search, forwards the token only to the gateway, and invalidates the cache", async () => {
  const source = await installJuinGateway();
  const form = await source.getSettingsForm();
  source.gateway.configure(GATEWAY_ORIGIN, GATEWAY_TOKEN);
  await rowAction(form, "gateway_enabled", "onValueChange", true);
  handler = (url) => juinCatalog(url.endsWith("?page=1") ? "mirror" : undefined);
  const [matched, discover] = await Promise.all([
    source.getSearchResults({ title: "miRrOr" }),
    source.getDiscoverSectionItems(JUIN_CATALOG_SECTION),
  ]);
  assert.equal(matched.items[0].mangaId, "mirror");
  assert.equal(discover.items[0].mangaId, "mirror");
  assert.equal(fetched.length, 2);
  assert.ok(
    fetched.every(
      ({ url, headers }) =>
        url.startsWith(`${GATEWAY_ORIGIN}/v1/juinjutsu/catalog?`) &&
        headers.authorization === `Bearer ${GATEWAY_TOKEN}` &&
        !headers.referer,
    ),
  );
  await source.getSearchResults({ title: "" });
  assert.equal(fetched.length, 2);
  await rowAction(form, "gateway_clear_cache", "onSelect");
  await source.getSearchResults({ title: "" });
  assert.equal(fetched.length, 4);

  handler = async () => ({
    ...juinCatalog(),
    body: await readFile("fixtures/juinjutsu/chapter-pages.json", "utf8"),
  });
  const chapter = await source.getChapterDetails({
    chapterId: "7171",
    sourceManga: { mangaId: "real" },
  });
  assert.equal(chapter.pages.length, 21);
  assert.match(fetched.at(-1).url, /api\/reader\/chapter\/id\/7171$/u);
  assert.equal(fetched.at(-1).headers.authorization, undefined);
});

const gatewayFailures = {
  "token rifiutato": { status: 401, body: '{"error":"UNAUTHORIZED"}' },
  "verifica richiesta": { status: 403, body: '{"error":"HUMAN_VERIFICATION_REQUIRED"}' },
  "accesso negato": { status: 403, body: '{"error":"ACCESS_DENIED"}' },
  "limite raggiunto": { status: 429, body: '{"error":"RATE_LIMITED"}' },
  "errore server": { status: 500, body: '{"error":"UPSTREAM_UNAVAILABLE"}' },
  "schema errato": { status: 200, body: '{"comics":[{"stub":"a"}]}' },
  "HTML intermedio": {
    status: 200,
    body: "<!DOCTYPE html><title>Attendi</title>",
    headers: { "content-type": "text/html" },
  },
  redirect: { status: 200, body: '{"comics":[]}', url: "https://different.example.test/" },
  "servizio irraggiungibile": undefined,
};

for (const [scenario, failure] of Object.entries(gatewayFailures)) {
  await test(`Juin Gateway: ${scenario}, ripartenza dal catalogo nativo senza mescolare pagine`, async () => {
    const source = await installJuinGateway();
    source.gateway.configure(GATEWAY_ORIGIN, GATEWAY_TOKEN);
    source.gateway.setEnabled(true);
    handler = (url) => {
      if (url.startsWith(NATIVE_JUIN_CATALOG))
        return juinCatalog(url.endsWith("/1") ? "native" : undefined);
      if (url.endsWith("?page=1")) return juinCatalog("mirror");
      if (!failure) throw new Error("simulated transport unavailable");
      return { ...juinCatalog(), ...failure };
    };
    const result = await source.getSearchResults({ title: "" });
    assert.deepEqual(
      result.items.map(({ mangaId }) => mangaId),
      ["native"],
    );
    // Two gateway pages, then the only native one: it is not full, so it is the last.
    assert.equal(fetched.length, 3);
    await source.getSearchResults({ title: "" });
    assert.equal(fetched.length, 3);
  });
}

await test("Juin catalogue: pages of 100 until a shorter one; a missing list is an error", async () => {
  const source = await installJuinGateway();
  const series = (page, count) =>
    Array.from({ length: count }, (_, i) => ({ id: i + 1, stub: `s${page}-${i}`, name: `S${i}` }));
  handler = (url) => catalog(...series(url.at(-1), url.endsWith("/1") ? 100 : 14));
  assert.equal((await source.getSearchResults({ title: "" })).items.length, 114);
  assert.equal(fetched.length, 2);
  for (const failure of [{ status: 404 }, { status: 200, body: "{}" }]) {
    source.clearNetworkCache();
    handler = () => failure;
    await assert.rejects(source.getSearchResults({ title: "" }), /Juin Jutsu/u);
  }
});

await test("Juin Gateway stops waiting after its deadline and blocks redirects that carry the gateway token", async () => {
  const source = await installJuinGateway();
  source.gateway.configure(GATEWAY_ORIGIN, GATEWAY_TOKEN);
  source.gateway.setEnabled(true);
  let timeOut;
  let settle;
  let reachedGateway;
  const reached = new Promise((resolve) => {
    reachedGateway = resolve;
  });
  const originalSleep = Application.sleep;
  Application.sleep = (seconds) =>
    seconds > 1
      ? new Promise((resolve) => {
          timeOut = resolve;
        })
      : originalSleep(seconds);
  handler = (url) => {
    if (url.startsWith(NATIVE_JUIN_CATALOG))
      return juinCatalog(url.endsWith("/1") ? "native" : undefined);
    return new Promise((resolve) => {
      settle = resolve;
      reachedGateway(url);
    });
  };
  const pending = source.getSearchResults({ title: "" });
  const activeUrl = await reached;
  const proposed = { url: "https://different.example.test/", method: "GET" };
  assert.equal(await source.gateway.handleRedirect(proposed, { url: activeUrl }), undefined);
  assert.equal(
    await source.gateway.handleRedirect(
      { ...proposed, headers: { Authorization: `Bearer ${GATEWAY_TOKEN}` } },
      { url: proposed.url },
    ),
    undefined,
  );
  assert.equal(
    await source.gateway.handleRedirect(proposed, { url: NATIVE_JUIN_CATALOG }),
    proposed,
  );
  try {
    timeOut();
    assert.deepEqual(
      (await pending).items.map(({ mangaId }) => mangaId),
      ["native"],
    );
  } finally {
    settle(juinCatalog("late"));
  }
});

// ---------------------------------------------------------------- BatCave via Network Gateway (T5)

const BATCAVE_FETCH = `${GATEWAY_ORIGIN}/v1/sources/batcave/fetch`;
const BATCAVE_HOME = await readFile("fixtures/batcave/home-2026-10.html", "utf8");
const BATCAVE_CHAPTER_DATA = await readFile("fixtures/batcave/chapter-data-2026-10.json", "utf8");
const BATCAVE_DETAIL = await readFile("fixtures/batcave/detail-batman-2025-2026-10.html", "utf8");
const batcave = { skip: !sources.Batcave && "Batcave missing" };

function gatewayJson(body, status = 200) {
  return { status, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

function relayed(body, { status = 200, type = "text/html; charset=utf-8", url } = {}) {
  return gatewayJson({ status, url, headers: { "content-type": type }, body });
}

/** Fresh runtime; gateway timeouts wait until `expire()` instead of real seconds. */
async function installBatCaveGateway({ configure = true, enable = true } = {}) {
  const source = sources.Batcave;
  await install(source);
  source.gateway.reset();
  source.requestManager.markBypassCompleted();
  source.clearNetworkCache();
  const rateSleep = Application.sleep;
  const timers = [];
  Application.sleep = (seconds) =>
    seconds > 1 ? new Promise((resolve) => timers.push(resolve)) : rateSleep(seconds);
  if (configure) source.gateway.configure(GATEWAY_ORIGIN, GATEWAY_TOKEN);
  if (enable) source.gateway.setEnabled(true);
  fetched.length = 0;
  return { source, expire: () => timers.splice(0).forEach((resolve) => resolve()) };
}

const nativeBatCave = (url) => {
  if (url === "https://batcave.biz/page/1") {
    return { status: 200, headers: { "content-type": "text/html" }, body: BATCAVE_HOME };
  }
  return CHALLENGE;
};

await test(
  "BatCave Gateway spento o incompleto: nessuna richiesta al gateway, nativo e banner",
  batcave,
  async () => {
    for (const options of [
      { configure: false, enable: false },
      { configure: false, enable: true },
      { configure: true, enable: false },
    ]) {
      const { source } = await installBatCaveGateway(options);
      handler = nativeBatCave;
      const { items } = await source.getDiscoverSectionItems({ id: "latest" }, undefined);
      assert.ok(items.length > 10, JSON.stringify(options));
      const banner = await source.getMangaDetails("1-x.html").catch((error) => error);
      assert.equal(banner.type, "cloudflareError", JSON.stringify(options));
      assert.ok(
        fetched.every(
          ({ url, headers }) => url.startsWith("https://batcave.biz/") && !headers.authorization,
        ),
        JSON.stringify(options),
      );
    }
    const form = await sources.Batcave.getSettingsForm();
    const section = form.getSections().find(({ id }) => id === "tascabile_network_gateway");
    assert.equal(section.header, "Avanzate – Network Gateway (opzionale)");
    assert.equal(gatewayRow(form, "gateway_enabled").value, false);
  },
);

await test(
  "BatCave Gateway incapsula le richieste della fonte e ricostruisce la risposta per i parser",
  batcave,
  async () => {
    const { source } = await installBatCaveGateway();
    handler = (url, headers) => {
      assert.equal(url, BATCAVE_FETCH, "no direct request to batcave.biz");
      assert.equal(headers.authorization, `Bearer ${GATEWAY_TOKEN}`);
      // Paperback's cookie interceptor may add an empty header; no site cookie reaches the gateway.
      assert.ok(!headers.cookie);
      assert.equal(headers.referer, undefined);
      assert.equal(headers["sec-fetch-mode"], undefined);
      const envelope = JSON.parse(fetched.at(-1).body);
      if (envelope.url.endsWith("getChapterData")) {
        return relayed(BATCAVE_CHAPTER_DATA, { type: "application/json" });
      }
      if (envelope.url.endsWith(".html")) return relayed(BATCAVE_DETAIL);
      return relayed(BATCAVE_HOME, { url: envelope.url });
    };

    const sections = await source.getDiscoverSections();
    assert.ok(sections.length >= 1);
    const latest = await source.getDiscoverSectionItems({ id: "latest" }, undefined);
    assert.ok(latest.items.length > 10);
    assert.deepEqual(JSON.parse(fetched.at(-1).body), {
      method: "GET",
      url: "https://batcave.biz/page/1",
      headers: {},
      body: null,
    });
    assert.equal(fetched.at(-1).method, "POST");

    const series = await source.getMangaDetails("33758-batman-2025.html");
    assert.equal(series.mangaInfo.primaryTitle, "Batman (2025-)");
    const pages = await source.getChapterDetails({
      chapterId: "reader/33758/1234abc",
      sourceManga: { mangaId: "33758-batman-2025.html" },
    });
    assert.ok(pages.pages.length > 0);
    assert.ok(pages.pages.every((page) => page.startsWith("https://")));
    assert.deepEqual(JSON.parse(fetched.at(-1).body), {
      method: "POST",
      url: "https://batcave.biz/engine/ajax/controller.php?mod=api&action=reader/getChapterData",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ news_id: "33758", chapter_id: "1234" }),
    });
    assert.ok(fetched.every(({ url }) => url === BATCAVE_FETCH));
    assert.match(source.gateway.statusLabel, /via gateway/u);

    // The gateway only ever sees the source's page hosts; images stay native.
    assert.equal(
      source.gateway.routes({ url: "https://img.batcave.biz/1.webp", method: "GET" }),
      false,
    );
    assert.equal(
      source.gateway.routes({ url: "https://batcave.biz.evil.test/", method: "GET" }),
      false,
    );
    assert.equal(source.gateway.routes({ url: "https://batcave.biz/", method: "GET" }), true);
  },
);

await test("BatCave Gateway mantiene UTF-8 e gli status della fonte", batcave, async () => {
  const { source } = await installBatCaveGateway();
  const detail = BATCAVE_DETAIL.replaceAll("Batman (2025-)", "Batman – Café ★ 𝔅");
  handler = () => relayed(detail);
  const series = await source.getMangaDetails("33758-batman-2025.html");
  assert.equal(series.mangaInfo.primaryTitle, "Batman – Café ★ 𝔅");
  // Same bytes from the fallback encoder used where TextEncoder is missing.
  const { TextEncoder: nativeEncoder } = globalThis;
  globalThis.TextEncoder = undefined;
  try {
    const again = await source.getMangaDetails("33758-batman-2025.html");
    assert.equal(again.mangaInfo.primaryTitle, "Batman – Café ★ 𝔅");
  } finally {
    globalThis.TextEncoder = nativeEncoder;
  }
  handler = () => relayed("<html><title>Not found</title></html>", { status: 404 });
  await assert.rejects(source.getMangaDetails("1-missing.html"), /Content not found/u);
  assert.ok(fetched.every(({ url }) => url === BATCAVE_FETCH));
});

const batcaveGatewayFailures = {
  "verifica richiesta": () => gatewayJson({ error: "HUMAN_VERIFICATION_REQUIRED" }, 403),
  "token rifiutato": () => gatewayJson({ error: "UNAUTHORIZED" }, 401),
  "FlareSolverr fermo": () => gatewayJson({ error: "SOLVER_UNAVAILABLE" }, 503),
  "risposta non valida": () => gatewayJson({ status: "200", body: 1 }),
  "pagina HTML del proxy": () => ({
    status: 502,
    headers: { "content-type": "text/html" },
    body: "<h1>Bad gateway</h1>",
  }),
  irraggiungibile: () => {
    throw new Error("simulated transport unavailable");
  },
};

for (const [scenario, failure] of Object.entries(batcaveGatewayFailures)) {
  await test(
    `BatCave Gateway: ${scenario}, stessa richiesta via nativa con banner e pausa di 30 s`,
    batcave,
    async () => {
      const { source } = await installBatCaveGateway();
      handler = (url, headers) => {
        if (url === BATCAVE_FETCH) return failure();
        assert.equal(headers.authorization, undefined, "the token never reaches the site");
        return CHALLENGE;
      };
      const banner = await source.getMangaDetails("1-x.html").catch((error) => error);
      assert.equal(banner.type, "cloudflareError");
      assert.equal(banner.resolutionRequest.url, "https://batcave.biz/1-x.html");
      assert.deepEqual(
        fetched.map(({ url }) => url),
        [BATCAVE_FETCH, "https://batcave.biz/1-x.html"],
      );
      if (scenario === "token rifiutato") {
        assert.equal(source.gateway.statusLabel, "Token rifiutato dal gateway");
      }

      // Paused: the next request goes native at once, without another gateway attempt.
      source.requestManager.markBypassCompleted();
      handler = nativeBatCave;
      assert.ok(
        (await source.getDiscoverSectionItems({ id: "latest" }, undefined)).items.length > 10,
      );
      assert.equal(fetched.filter(({ url }) => url === BATCAVE_FETCH).length, 1);
    },
  );
}

for (const [error, status] of [
  ["INVALID_REQUEST", 400],
  ["ACCESS_DENIED", 403],
  ["UPSTREAM_UNAVAILABLE", 502],
  ["UPSTREAM_INVALID", 502],
  ["UPSTREAM_REDIRECT", 502],
  ["UPSTREAM_TOO_LARGE", 502],
  ["UPSTREAM_TIMEOUT", 504],
]) {
  await test(
    `BatCave Gateway: ${error} riguarda un solo indirizzo, il gateway resta in uso`,
    batcave,
    async () => {
      const { source } = await installBatCaveGateway();
      handler = (url) => {
        if (url !== BATCAVE_FETCH) return { status: 200, body: BATCAVE_DETAIL };
        return JSON.parse(fetched.at(-1).body).url.endsWith(".html")
          ? gatewayJson({ error }, status)
          : relayed(BATCAVE_HOME);
      };
      const series = await source.getMangaDetails("33758-batman-2025.html");
      assert.equal(series.mangaInfo.primaryTitle, "Batman (2025-)");
      assert.equal(fetched.at(-1).url, "https://batcave.biz/33758-batman-2025.html");
      assert.match(source.gateway.statusLabel, /ultima pagina/iu);

      fetched.length = 0;
      const latest = await source.getDiscoverSectionItems({ id: "latest" }, undefined);
      assert.ok(latest.items.length > 10);
      assert.deepEqual(
        fetched.map(({ url }) => url),
        [BATCAVE_FETCH],
      );
    },
  );
}

await test(
  "BatCave Gateway: timeout, poi nativo; un redirect con il token viene annullato",
  batcave,
  async () => {
    const { source, expire } = await installBatCaveGateway();
    let settle;
    let reachedGateway;
    const reached = new Promise((resolve) => {
      reachedGateway = resolve;
    });
    handler = (url) => {
      if (url !== BATCAVE_FETCH) return nativeBatCave(url);
      return new Promise((resolve) => {
        settle = resolve;
        reachedGateway();
      });
    };
    const pending = source.getDiscoverSectionItems({ id: "latest" }, undefined);
    await reached;
    const proposed = { url: "https://different.example.test/", method: "GET" };
    assert.equal(await source.gateway.handleRedirect(proposed, { url: BATCAVE_FETCH }), undefined);
    assert.equal(
      await source.gateway.handleRedirect(
        { ...proposed, headers: { Authorization: `Bearer ${GATEWAY_TOKEN}` } },
        { url: "https://batcave.biz/" },
      ),
      undefined,
    );
    assert.equal(
      await source.gateway.handleRedirect(proposed, { url: "https://batcave.biz/" }),
      proposed,
    );
    try {
      expire();
      assert.ok((await pending).items.length > 10);
      assert.equal(fetched.at(-1).url, "https://batcave.biz/page/1");
      assert.equal(fetched.at(-1).headers.authorization, undefined);
    } finally {
      settle(relayed(BATCAVE_HOME));
    }
  },
);

await test("BatCave Gateway: diagnosi dello stato della fonte sul gateway", batcave, async () => {
  const { source } = await installBatCaveGateway({ enable: false });
  const form = await source.getSettingsForm();
  const status = async (sourcesField) => {
    handler = () => gatewayJson({ ok: true, catalogEnabled: false, sources: sourcesField });
    await rowAction(form, "gateway_check", "onSelect");
    return source.gateway.statusLabel;
  };
  assert.equal(
    await status([{ id: "batcave", enabled: true, solverConfigured: true }]),
    "Gateway raggiungibile, fonte abilitata",
  );
  assert.match(
    await status([{ id: "batcave", enabled: true, solverConfigured: false }]),
    /senza servizio di verifica/u,
  );
  assert.equal(
    await status([{ id: "batcave", enabled: false, solverConfigured: true }]),
    "Fonte non abilitata sul gateway",
  );
  assert.equal(await status(undefined), "Fonte non abilitata sul gateway");
  assert.ok(fetched.every(({ url }) => url === `${GATEWAY_ORIGIN}/v1/status`));
  assert.equal(source.gateway.enabled, false);
});
