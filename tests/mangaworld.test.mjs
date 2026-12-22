// MangaWorld on pages captured on 2026-12-22, after the site was rebuilt.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { after, beforeEach, test } from "node:test";
import { pathToFileURL } from "node:url";

import { ContentRating } from "@paperback/types";
import { build } from "rolldown";

await mkdir("node_modules/.cache", { recursive: true });
const directory = await mkdtemp(resolve("node_modules/.cache/tascabile-mangaworld-"));
after(() => rm(directory, { recursive: true, force: true }));
await build({
  input: { generic: "src/generic/main.ts" },
  external: ["@paperback/types", "cheerio"],
  output: { dir: directory, format: "esm", entryFileNames: "[name].mjs" },
});
const { MangaWorldSource, trendingChapters } = await import(
  pathToFileURL(`${directory}/generic.mjs`).href
);
const fixture = (name) => readFile(`fixtures/mangaworld/${name}`, "utf8");
const [home, archive, adult, none, withVolumes, withoutVolumes, reader, feed] = await Promise.all(
  [
    "home-2026-12.html",
    "archive-2026-12.html",
    "archive-adulti-2026-12.html",
    "archive-vuoto-2026-12.html",
    "serie-volumi-2026-12.html",
    "serie-senza-volumi-2026-12.html",
    "lettore-2026-12.html",
    "feed-serie-2026-12.xml",
  ].map(fixture),
);

const BASE = "https://www.mangaworld.me";
const ONE_PIECE = "1708/one-piece";
const SEARCH = { title: "", metadata: {} };
/** Genres told by the RSS feed of a series, by its number. */
const feedWith = (...genres) =>
  `<rss><item><category>Manga</category>${genres.map((name) => `<category>${name}</category>`).join("")}</item></rss>`;

let state;
let answer;
let requested;
let source;
beforeEach(() => {
  state = new Map();
  requested = [];
  answer = (url) => {
    if (url === BASE || url.startsWith(`${BASE}/?page=`)) return home;
    if (url.startsWith(`${BASE}/archive`)) return archive;
    if (url.startsWith(`${BASE}/rss/manga/`)) return feedWith("Azione");
    if (url === `${BASE}/manga/${ONE_PIECE}`) return withVolumes;
    return undefined;
  };
  globalThis.Application = {
    getState: (key) => state.get(key),
    setState: (value, key) => state.set(key, value),
    arrayBufferToUTF8String: (data) => Buffer.from(data).toString("utf8"),
    async scheduleRequest({ url }) {
      requested.push(url);
      const body = answer(url);
      if (body === undefined) return [{ status: 404, headers: {}, url }, new ArrayBuffer(0)];
      return [{ status: 200, headers: {}, url }, new TextEncoder().encode(body).buffer];
    },
  };
  source = new MangaWorldSource(BASE);
});

const section = (id, metadata) => source.getDiscoverSectionItems({ id }, metadata);
const titles = ({ items }) => items.map((item) => item.title);
const queryOf = (url) => new URL(url).searchParams;

await test("Home: trending shows each series once, with the chapters it trends for", async () => {
  // The capture lists ten chapters for six series, five of them One Piece 28–32.
  const { items } = await section("popular_section");
  assert.equal(items.length, 6);
  assert.equal(items[0].mangaId, ONE_PIECE);
  assert.equal(items[0].supertitle, "Capitoli 28–32");
  assert.deepEqual(
    items[0].infoItems.map((item) => item.text),
    ["Manga", "In corso"],
  );
  assert.ok(items.every((item) => item.summary && item.imageUrl.startsWith("https://")));
});

await test("Home: latest chapters open the right chapter and go on to the next page", async () => {
  const first = await section("updated_section");
  assert.equal(first.items.length, 16);
  assert.deepEqual(first.metadata, { page: 2 });
  const { mangaId, chapterId, title, subtitle, imageUrl } = first.items[0];
  assert.deepEqual(
    [mangaId, chapterId, title, subtitle],
    [
      "5099/brynhildr-in-the-darkness",
      "6b2a9cf52b71774b1500ccfa",
      "Brynhildr in the Darkness",
      "Capitolo 180",
    ],
  );
  // The site's own small copy: these covers are shown as a list.
  assert.match(imageUrl, /^https:\/\/www\.mangaworld\.me\/thumbs\/card\/volumes\/6b2a9cf5/u);
  await section("updated_section", first.metadata);
  assert.ok(requested.includes(`${BASE}/?page=2`));
});

await test("Home: the month's ranking is not a copy of the trending chapters", async () => {
  const { items } = await section("mese_section");
  assert.equal(items.length, 10);
  assert.equal(items[0].subtitle, "Manga · 954 mila letture");
  const trending = titles(await section("popular_section"));
  assert.ok(titles({ items }).some((title) => !trending.includes(title)));
});

await test("Home: three sections share one request, and genres are asked only once", async () => {
  await Promise.all(
    ["popular_section", "updated_section", "mese_section"].map((id) => section(id)),
  );
  assert.equal(requested.filter((url) => url === BASE).length, 1);
  const lookups = requested.filter((url) => url.includes("/rss/"));
  assert.equal(new Set(lookups).size, lookups.length);
  // One Piece shows its genres among the trending chapters.
  assert.ok(!lookups.includes(`${BASE}/rss/manga/1708.xml`));

  // Remembered after a restart of the app too.
  source = new MangaWorldSource(BASE);
  requested.length = 0;
  await section("updated_section");
  assert.deepEqual(requested, [BASE]);
});

await test("Home: 18+ series are shown and rated, hidden genres are left out", async () => {
  const usual = answer;
  answer = (url) => {
    if (url.endsWith("/rss/manga/5099.xml")) return feedWith("Azione", "Adulti");
    if (url.endsWith("/rss/manga/2584.xml")) return feedWith("Slice of Life");
    return usual(url);
  };
  const BRYNHILDR = "Brynhildr in the Darkness";
  const { items } = await section("updated_section");
  assert.equal(items.length, 16);
  assert.equal(items.find((item) => item.title === BRYNHILDR).contentRating, ContentRating.ADULT);

  state.set("hide_tags", ["adulti"]);
  assert.ok(!titles(await section("updated_section")).includes(BRYNHILDR));

  state.set("hide_tags", ["azione"]);
  assert.deepEqual(titles(await section("popular_section")), []);
  state.set("hide_tags", []);
  state.set("hide_type", ["manhwa"]);
  assert.ok((await section("mese_section")).items.every((item) => !/Manhwa/u.test(item.subtitle)));
});

await test("Home: series with unknown genres are left out only for users who hide some", async () => {
  const usual = answer;
  answer = (url) => (url.endsWith("/rss/manga/5099.xml") ? undefined : usual(url));
  const { items } = await section("updated_section");
  assert.equal(items.length, 16);
  assert.equal(items[0].contentRating, undefined);
  state.set("hide_tags", ["yaoi"]);
  assert.equal((await section("updated_section")).items.length, 15);

  state.clear();
  source = new MangaWorldSource(BASE);
  answer = (url) => (url === BASE ? home.replace(/id="hero"/u, "") : undefined);
  assert.equal((await section("updated_section")).items.length, 16);
  state.set("hide_tags", ["yaoi"]);
  await assert.rejects(section("updated_section"), /MangaWorld HTTP 404/u);
});

await test("Home: a page in another format is an error, never an empty list", async () => {
  answer = () => "<html><body><h1>Manutenzione</h1></body></html>";
  for (const id of ["popular_section", "updated_section", "mese_section", "new_manga_section"]) {
    await assert.rejects(section(id), /MangaWorld: .*non riconosciut/u, id);
  }
  // The archive still answers, but its cards have changed.
  answer = () => archive.replaceAll("archive-card", "altro");
  await assert.rejects(section("new_manga_section"), /elenco delle serie non riconosciuto/u);
});

await test("trending labels: single, consecutive runs and scattered chapters", () => {
  assert.equal(trendingChapters(["Capitolo 356"]), "Capitolo 356");
  assert.equal(trendingChapters(["Capitolo 53", "Capitolo 54"]), "Capitoli 53–54");
  assert.equal(
    trendingChapters(["Capitolo 5", "Capitolo 9", "Capitolo 12"]),
    "Capitolo 5 e altri 2",
  );
  assert.equal(trendingChapters(["Oneshot", "Capitolo 2"]), "Oneshot e altri 1");
});

await test("search: cards, authors and next page", async () => {
  const { items, metadata } = await source.getSearchResults(SEARCH, undefined, undefined);
  assert.equal(items.length, 4);
  assert.deepEqual(
    [items[0].mangaId, items[0].title, items[0].subtitle],
    ["2906/99-reinforced-wooden-stick", "+99 Reinforced Wooden Stick", "Hongsil"],
  );
  assert.deepEqual(metadata, { page: 2 });

  source.requestManager.clearCache();
  answer = () => none;
  assert.deepEqual(await source.getSearchResults(SEARCH, undefined, undefined), {
    items: [],
    metadata: undefined,
  });
});

await test("search: 18+ series are shown and rated as such", async () => {
  answer = () => adult;
  // The old switch, on by default, no longer hides anything.
  state.set("hide_migrated_adult_content", true);
  const { items } = await source.getSearchResults(SEARCH, undefined, undefined);
  assert.equal(items.length, 3);
  assert.ok(items.every((item) => item.contentRating === ContentRating.ADULT));

  // Genres no longer readable: an error, not a page of 18+ series shown to everyone.
  source.requestManager.clearCache();
  const cards = adult.match(/<article class="card archive-card">[\s\S]*<\/article>/u)[0];
  answer = () => adult.replace(cards, cards + cards).replaceAll("?genre=", "?altro=");
  await assert.rejects(
    source.getSearchResults(SEARCH, undefined, undefined),
    /generi delle serie non riconosciuti/u,
  );
});

await test("search: exclusions are asked to the site and checked on every card", async () => {
  await source.loadFilters();
  state.set("hide_type", ["manhua"]);
  state.set("hide_tags", ["horror"]);
  const { items } = await source.getSearchResults(
    {
      title: " l'arma ",
      metadata: {
        genres: { azione: "included", drammatico: "excluded" },
        types: { manhwa: "excluded" },
        status: "ongoing",
        year: "2024",
      },
    },
    { page: 3 },
    { id: "top_rated" },
  );
  const query = queryOf(requested.at(-1));
  assert.equal(query.get("keyword"), "l'arma");
  assert.deepEqual(query.getAll("genre"), ["azione"]);
  assert.deepEqual(query.getAll("exclude"), ["drammatico", "horror"]);
  // The site can only include types: all but the excluded and the hidden one.
  assert.deepEqual(query.getAll("type"), ["doujinshi", "manga", "oneshot", "thai", "vietnamese"]);
  assert.deepEqual(
    [query.get("status"), query.get("year"), query.get("sort"), query.get("page")],
    ["ongoing", "2024", "top_rated", "3"],
  );
  assert.ok(!titles({ items }).includes("+99 Reinforced Wooden Stick"), "a drama manhwa");
});

await test("filters: genres, types and sort orders come from the archive form", async () => {
  const sorting = await source.getSortingOptions();
  assert.deepEqual(
    sorting.map((option) => option.id),
    ["relevance", "most_read", "less_read", "top_rated", "newest", "oldest", "a-z", "z-a"],
  );
  const genres = await section("genre_section");
  assert.equal(genres.items[0].name, "Azione");
  assert.deepEqual(genres.items[0].searchQuery.metadata, { genres: { azione: "included" } });
  assert.equal(genres.items.length, 36);
  assert.equal((await section("type_section")).items.length, 7);
  assert.equal(requested.length, 1);
});

await test("details: every field comes from the series page, not from the menu", async () => {
  const { mangaInfo } = await source.getMangaDetails(ONE_PIECE);
  assert.equal(mangaInfo.primaryTitle, "One Piece");
  assert.equal(mangaInfo.author, "ODA Eiichiro");
  assert.equal(mangaInfo.artist, "ODA Eiichiro");
  assert.equal(mangaInfo.status, "In corso");
  assert.match(mangaInfo.synopsis, /^Monkey D\. Rufy/u);
  assert.equal(mangaInfo.secondaryTitles[0], "Budak Getah");
  assert.match(mangaInfo.thumbnailUrl, /^https:\/\/cdn\.mangaworld\.me\/mangas\/5fa0c9e2/u);
  assert.deepEqual(
    mangaInfo.tagGroups[0].tags.map((tag) => tag.id),
    ["azione", "avventura", "commedia", "drammatico", "fantasy", "shounen"],
  );
  // The menu lists "Adulti" and "Maturo".
  assert.equal(mangaInfo.contentRating, ContentRating.EVERYONE);
  assert.deepEqual(mangaInfo.additionalInfo, {
    Fansub: "Ufficiale",
    Tipologia: "Manga",
    Anno: "1997",
    Visualizzazioni: "124.463.622",
    Lingua: "Italiano 🇮🇹",
  });

  answer = () => withoutVolumes;
  const other = (await source.getMangaDetails("2584/solo-max-level-newbie")).mangaInfo;
  assert.equal(other.author, "Maslow, REDICE, WAN.Z", "the label is plural here");
  assert.equal(other.additionalInfo.Fansub, "Walpurgis Scan");
});

await test("chapters: numbers, volumes and dates, first and last chapter included", async () => {
  const chapters = await source.getChapters({ mangaId: ONE_PIECE, mangaInfo: {} });
  assert.deepEqual(
    chapters.map((item) => [item.chapterId, item.chapNum, item.volume, item.title]),
    [
      ["6b2820006d104ce89f0af563", 1202, 117, ""],
      ["6b15b4892bb1f1be900e0d32", 1201, 117, ""],
      ...chapters.slice(2).map((item) => [item.chapterId, item.chapNum, item.volume, ""]),
    ],
  );
  assert.equal(chapters.length, 6);
  assert.equal(chapters.at(-1).volume, 1);
  const date = chapters[0].publishDate;
  assert.deepEqual([date.getFullYear(), date.getMonth(), date.getDate()], [2026, 11, 20]);
  // Details and chapters share one request.
  await source.getMangaDetails(ONE_PIECE);
  assert.equal(requested.length, 1);

  // Without volumes the "Ultimo capitolo" and "Primo capitolo" buttons come first in the page.
  answer = () => withoutVolumes.replace(">Capitolo 218<", ">Capitolo 28.5<");
  const loose = await source.getChapters({ mangaId: "2584/solo", mangaInfo: {} });
  assert.deepEqual(
    loose.map((item) => [item.chapNum, item.volume, item.title, item.version]),
    [
      [219, undefined, "", "Walpurgis Scan"],
      [28.5, undefined, "", "Walpurgis Scan"],
      [0, undefined, "", "Walpurgis Scan"],
    ],
  );
  source.requestManager.clearCache();
  answer = () => withoutVolumes.replace(">Capitolo 219<", ">Oneshot<");
  const [oneshot] = await source.getChapters({ mangaId: "2584/solo", mangaInfo: {} });
  assert.deepEqual([oneshot.chapNum, oneshot.title], [0, "Oneshot"]);
});

await test("chapters: a series without any is fine, an unreadable list is an error", async () => {
  const chapters = () => source.getChapters({ mangaId: ONE_PIECE, mangaInfo: {} });
  answer = () => withVolumes.replaceAll("ch-row", "altro");
  await assert.rejects(chapters(), /elenco dei capitoli non riconosciuto/u);
  answer = () => withVolumes.replaceAll("ch-row", "altro").replace("1204 capitoli", "0 capitoli");
  assert.deepEqual(await chapters(), []);
  source.requestManager.clearCache();
  answer = () => "<html><title>Just a moment...</title></html>";
  await assert.rejects(chapters(), /scheda della serie non riconosciuta/u);
});

const chapter = { chapterId: "6b2820006d104ce89f0af563", sourceManga: { mangaId: ONE_PIECE } };

await test("reader: every page in order, with a single request", async () => {
  answer = () => reader;
  const { id, mangaId, pages } = await source.getChapterDetails(chapter);
  assert.deepEqual([id, mangaId], [chapter.chapterId, ONE_PIECE]);
  assert.equal(pages.length, 20);
  assert.deepEqual(
    pages.map((url) => Number.parseInt(url.split("/").pop(), 10)),
    Array.from({ length: 20 }, (_, index) => index + 1),
  );
  assert.deepEqual(requested, [`${BASE}/manga/${ONE_PIECE}/read/${chapter.chapterId}?style=list`]);
});

await test("reader: missing pages, no pages and HTTP errors are readable errors", async () => {
  answer = () => reader.replace(/<img class="reader-page"[^>]*>/u, "");
  await assert.rejects(source.getChapterDetails(chapter), /incompleto \(19 di 20 trovate\)/u);
  answer = () => reader.replaceAll("reader-page", "altro");
  await assert.rejects(source.getChapterDetails(chapter), /nessuna pagina valida/u);
  answer = () => undefined;
  await assert.rejects(source.getChapterDetails(chapter), /MangaWorld HTTP 404/u);
});

await test("reader: another domain for the images changes nothing", async () => {
  answer = () => reader.replaceAll("cdn.mangaworld.me", "cdn.mangaworld.example");
  assert.equal((await source.getChapterDetails(chapter)).pages.length, 20);
});

await test("the RSS feed gives the same genres as the series page", async () => {
  answer = (url) => (url === BASE ? home.replace(/id="hero"/u, "") : feed);
  await section("mese_section");
  const [, ...genres] = JSON.parse(state.get("series-genres"))[ONE_PIECE];
  assert.deepEqual(genres, ["azione", "avventura", "commedia", "drammatico", "fantasy", "shounen"]);
});
