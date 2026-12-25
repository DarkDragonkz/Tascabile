import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { build } from "rolldown";

const BASE = "https://batcave.biz";
// Pages captured on 27 October 2026 from the live site (raw server HTML).
const fixture = (name) => readFile(`fixtures/batcave/${name}`);

const requests = [];
// When set, every page except the site root answers with this status and an error page.
let failWith;
// When set, every request answers 200 with this body.
let answerWith;
await mkdir("node_modules/.cache", { recursive: true });
const directory = await mkdtemp(resolve("node_modules/.cache/tascabile-batcave-"));
after(() => rm(directory, { recursive: true, force: true }));
await build({
  input: { batcave: "src/Batcave/main.ts" },
  external: ["@paperback/types", "cheerio", "htmlparser2"],
  output: { dir: directory, format: "esm", entryFileNames: "[name].mjs" },
});

const routes = {
  [`GET ${BASE}`]: async () => Buffer.from("<html></html>"),
  [`GET ${BASE}/page/1`]: () => fixture("home-2026-10.html"),
  [`GET ${BASE}/search/batman`]: () => fixture("search-batman-2026-10.html"),
  [`POST ${BASE}/comix/`]: () => fixture("top-rated-2026-10.html"),
  [`GET ${BASE}/33758-batman-2025.html`]: () => fixture("detail-batman-2025-2026-10.html"),
  [`POST ${BASE}/engine/ajax/controller.php?mod=api&action=reader/getChapterData`]: () =>
    fixture("chapter-data-2026-10.json"),
};
const state = new Map();
globalThis.Application = {
  getState: (key) => state.get(key),
  setState: (value, key) => state.set(key, value),
  getDefaultUserAgent: async () => "test",
  arrayBufferToUTF8String: (data) => Buffer.from(data).toString("utf8"),
  Selector: (target, method) => ({ target, method }),
  async scheduleRequest(request) {
    requests.push(request);
    if (failWith && request.url !== BASE) {
      const page = new TextEncoder().encode(
        "<html><title>Error</title><body>Too many requests</body></html>",
      );
      return [
        { status: failWith, headers: { "content-type": "text/html" }, url: request.url },
        page.buffer,
      ];
    }
    if (answerWith !== undefined) {
      const page = new TextEncoder().encode(answerWith);
      return [
        { status: 200, headers: { "content-type": "text/html" }, url: request.url },
        page.buffer,
      ];
    }
    const route = routes[`${request.method} ${request.url}`];
    if (!route) return [{ status: 404, headers: {}, url: request.url }, new ArrayBuffer(0)];
    const body = await route();
    const data = body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
    return [{ status: 200, headers: { "content-type": "text/html" }, url: request.url }, data];
  },
};
const { Batcave: source } = await import(pathToFileURL(`${directory}/batcave.mjs`).href);

await test("Latest Updates reads the front page cards", async () => {
  const { items, metadata } = await source.getDiscoverSectionItems({ id: "latest" }, undefined);
  assert.equal(items.length, 24);
  assert.deepEqual(
    { id: items[0].mangaId, title: items[0].title },
    {
      id: "38936-star-wars-the-mandalorian-and-grogu-nightmare-on-nevarro-2026.html",
      // The trailing "hot" icon <span> is not part of the title.
      title: "Star Wars: The Mandalorian and Grogu – Nightmare on Nevarro (2026-)",
    },
  );
  // Direct from BatCave: images.weserv.nl was refused by the site (403) in November 2026.
  assert.ok(items.every((item) => item.imageUrl.startsWith(`${BASE}/uploads/mini/`)));
  assert.deepEqual(metadata, { page: 2 });
});

await test("image URLs: BatCave hosts go HTTPS directly, other HTTP hosts via proxy", () => {
  const absolute = (url) => source.absoluteUrl(url);
  assert.equal(absolute("/uploads/a.webp"), `${BASE}/uploads/a.webp`);
  assert.equal(absolute("http://img.batcave.biz/img/1.jpg"), "https://img.batcave.biz/img/1.jpg");
  assert.equal(absolute("http://batcave.biz/uploads/a.webp"), `${BASE}/uploads/a.webp`);
  // A look-alike host is not BatCave.
  assert.match(absolute("http://batcave.biz.example/a.jpg"), /^https:\/\/wsrv\.nl\/\?url=/u);
  assert.equal(absolute("//img.batcave.biz/a.jpg"), "https://img.batcave.biz/a.jpg");
});

for (const status of [403, 429, 503]) {
  await test(`HTTP ${status} is an error, not an empty list or a blank series`, async () => {
    failWith = status;
    source.clearNetworkCache();
    try {
      await assert.rejects(source.getSearchResults({ title: "batman" }, undefined), {
        message: new RegExp(`BatCave HTTP ${status}`, "u"),
      });
      await assert.rejects(source.getMangaDetails("33758-batman-2025.html"), {
        message: new RegExp(`BatCave HTTP ${status}`, "u"),
      });
    } finally {
      failWith = undefined;
    }
  });
}

await test("Top Rated banners carry synopsis, publisher and year", async () => {
  const { items, metadata } = await source.getDiscoverSectionItems({ id: "top_rated" }, undefined);
  assert.equal(items.length, 10);
  const [first] = items;
  assert.equal(first.type, "featuredCarouselItem");
  assert.equal(first.title, "Harley Quinn Fartacular: Silent Butt Deadly (2025-)");
  assert.ok(first.summary.length > 20);
  assert.deepEqual(
    first.infoItems.map((item) => item.text),
    ["DC Comics", "2025"],
  );
  assert.match(requests.at(-1).body, /dlenewssortby=rating&dledirection=desc/u);
  assert.deepEqual(metadata, { page: 2 });
});

await test("text search lists series with absolute covers", async () => {
  const { items, metadata } = await source.getSearchResults({ title: "batman" }, undefined);
  assert.equal(items.length, 10);
  assert.deepEqual(
    { id: items[0].mangaId, title: items[0].title },
    { id: "33758-batman-2025.html", title: "Batman (2025-)" },
  );
  assert.ok(items.every((item) => item.imageUrl.startsWith(`${BASE}/uploads/`)));
  assert.deepEqual(metadata, { page: 2 });
});

await test("details read linked Writer/Artist rows and only real genres", async () => {
  const { mangaInfo } = await source.getMangaDetails("33758-batman-2025.html");
  assert.equal(mangaInfo.primaryTitle, "Batman (2025-)");
  assert.equal(mangaInfo.author, "Matt Fraction");
  assert.equal(mangaInfo.artist, "Jorge Jiménez");
  assert.equal(mangaInfo.status, "Ongoing");
  assert.equal(mangaInfo.thumbnailUrl, `${BASE}/uploads/posts/hd/33758.webp`);
  assert.match(mangaInfo.synopsis, /^A new dawn breaks over Gotham City/u);
  // User folders from "In collections" ("All of DC 1535") are not genres.
  assert.deepEqual(
    mangaInfo.tagGroups[0].tags.map((tag) => tag.title),
    ["action", "adventure", "crime", "fighting", "martial arts", "superhero"],
  );
});

await test("chapters come from window.__DATA__ with issue numbers and dates", async () => {
  const sourceManga = { mangaId: "33758-batman-2025.html" };
  const chapters = await source.getChapters(sourceManga);
  assert.equal(chapters.length, 14);
  const [latest] = chapters;
  assert.deepEqual(
    { id: latest.chapterId, num: latest.chapNum, title: latest.title },
    { id: "reader/33758/276264", num: 14, title: "" },
  );
  assert.deepEqual(
    [latest.publishDate.getFullYear(), latest.publishDate.getMonth(), latest.publishDate.getDate()],
    [2026, 9, 7],
  );
  assert.equal(chapters.at(-1).chapNum, 1);
});

await test("chapter pages come from the reader API in order", async () => {
  const details = await source.getChapterDetails({
    chapterId: "reader/33758/276264",
    sourceManga: { mangaId: "33758-batman-2025.html" },
  });
  assert.deepEqual(JSON.parse(requests.at(-1).body), { news_id: "33758", chapter_id: "276264" });
  assert.equal(details.pages.length, 37);
  assert.ok(
    details.pages.every((url) => url.startsWith("https://img.batcave.biz/img/34/33758/276264/")),
  );
  assert.deepEqual(
    details.pages.slice(0, 3).map((url) => url.match(/\/(\d+)-[0-9a-f]+\.jpg/u)[1]),
    ["1", "2", "3"],
  );
});

await test("an unrecognised answer is an error, not an empty series or chapter", async () => {
  const sourceManga = { mangaId: "33758-batman-2025.html" };
  const chapter = { chapterId: "reader/33758/276264", sourceManga };
  try {
    for (const page of ["<html><title>Maintenance</title></html>", '{"data":{"images":[]}}']) {
      answerWith = page;
      source.clearNetworkCache();
      await assert.rejects(source.getChapters(sourceManga), /BatCave: series page not recognised/u);
      await assert.rejects(source.getChapterDetails(chapter), /BatCave: no pages/u);
    }
  } finally {
    answerWith = undefined;
    source.clearNetworkCache();
  }
});

await test("details and chapters share one request; an error page is never kept", async () => {
  const mangaId = "33758-batman-2025.html";
  source.clearNetworkCache();
  answerWith = "<html><title>Maintenance</title></html>";
  await assert.rejects(source.getMangaDetails(mangaId), /series page not recognised/u);
  answerWith = undefined;
  requests.length = 0;
  await source.getMangaDetails(mangaId);
  assert.ok((await source.getChapters({ mangaId })).length > 0);
  assert.equal(requests.length, 1);
});

await test("a Home page without its cards is an error, not an empty section", async () => {
  answerWith = "<html><title>Maintenance</title></html>";
  try {
    for (const id of ["latest", "top_rated"]) {
      await assert.rejects(
        source.getDiscoverSectionItems({ id }, undefined),
        /Home not recognised/u,
      );
    }
  } finally {
    answerWith = undefined;
  }
});

await test("chapter titles keep only what is not the series name or issue number", () => {
  const title = (text, posi) => source.chapterTitle({ title: text, posi }, "Batman (2025-)");
  assert.equal(title("Batman (2025-) #14", 14), "");
  assert.equal(title("Batman (2025-) #14 Noir Edition", 14), "Noir Edition");
  assert.equal(title("Batman (2025-) Annual 1", 15), "Annual 1");
  // The printed number differs from the site's position: keep it visible.
  assert.equal(title("Batman (2025-) #0", 1), "#0");
  assert.equal(title("Something else", 3), "Something else");
  assert.equal(source.parseDate("7.10.2026").getMonth(), 9);
  assert.equal(source.parseDate(""), undefined);
});
