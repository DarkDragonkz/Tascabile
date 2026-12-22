import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { after, beforeEach, test } from "node:test";
import { pathToFileURL } from "node:url";

import { build } from "rolldown";

await mkdir("node_modules/.cache", { recursive: true });
const directory = await mkdtemp(resolve("node_modules/.cache/tascabile-tests-"));
after(() => rm(directory, { recursive: true, force: true }));
await build({
  input: {
    cache: "src/common/requestCache.ts",
    filters: "src/generic/filters.ts",
    network: "src/generic/network.ts",
    fansub: "src/FansubGeneric/network.ts",
    forms: "src/generic/forms.ts",
  },
  external: ["@paperback/types", "cheerio"],
  output: { dir: directory, format: "esm", entryFileNames: "[name].mjs" },
});
const load = (name) => import(pathToFileURL(`${directory}/${name}.mjs`).href);
const { RequestCache } = await load("cache");
const { SearchFilters } = await load("filters");
const { Requests } = await load("network");
const { APIRequests } = await load("fansub");
const { Forms } = await load("forms");
const homePage = await readFile("fixtures/mangaworld/home-2026-12.html", "utf8");
const archivePage = await readFile("fixtures/mangaworld/archive-2026-12.html", "utf8");
let state;
beforeEach(() => {
  state = new Map();
  globalThis.Application = {
    getState: (key) => state.get(key),
    setState: (value, key) => state.set(key, value),
    arrayBufferToUTF8String: (data) => Buffer.from(data).toString("utf8"),
    Selector: (target, method) => ({ target, method }),
    invalidateDiscoverSections() {},
  };
});
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

await test("concurrent requests share one load and reuse the cached response", async () => {
  const cache = new RequestCache();
  const response = deferred();
  let requests = 0;
  const fetch = () => {
    requests++;
    return response.promise;
  };
  const a = cache.get("url", 60, fetch);
  const b = cache.get("url", 60, fetch);
  await Promise.resolve();
  assert.equal(requests, 1);
  response.resolve("data");
  assert.deepEqual(await Promise.all([a, b]), ["data", "data"]);
  assert.equal(await cache.get("url", 60, fetch), "data");
  assert.equal(requests, 1);
});

await test("clearing during a request keeps the new pending request registered", async () => {
  const cache = new RequestCache();
  const old = deferred(),
    fresh = deferred();
  const a = cache.get("url", 60, () => old.promise);
  cache.clear();
  const b = cache.get("url", 60, () => fresh.promise);
  old.resolve("stale");
  assert.equal(await a, "stale");
  let duplicate = false;
  const c = cache.get("url", 60, () => {
    duplicate = true;
    return "wrong";
  });
  fresh.resolve("fresh");
  assert.deepEqual(await Promise.all([b, c]), ["fresh", "fresh"]);
  assert.equal(duplicate, false);
});

await test("an old response finishing last cannot overwrite a refreshed cache", async () => {
  const cache = new RequestCache();
  const old = deferred();
  const a = cache.get("url", 60, () => old.promise);
  cache.clear();
  await cache.get("url", 60, async () => "fresh");
  old.resolve("stale");
  await a;
  assert.equal(await cache.get("url", 60, async () => "unexpected"), "fresh");
});

await test("a rejected load can be retried; zero TTL never stores a response", async () => {
  const cache = new RequestCache();
  await assert.rejects(
    cache.get("url", 60, () => {
      throw new Error("offline");
    }),
    /offline/,
  );
  assert.equal(await cache.get("url", 0, async () => "first"), "first");
  assert.equal(await cache.get("url", 0, async () => "second"), "second");
});

await test("cached responses expire and the cache remains bounded", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const cache = new RequestCache();
  await cache.get("url", 1, async () => "first");
  t.mock.timers.tick(1001);
  assert.equal(await cache.get("url", 60, async () => "fresh"), "fresh");
  for (let i = 0; i < 64; i++) await cache.get(`other-${i}`, 60, async () => i);
  assert.equal(await cache.get("url", 60, async () => "evicted"), "evicted");
});

for (const kind of ["MangaWorld", "fansub"]) {
  await test(`${kind} network coalesces requests and invalidates safely`, async () => {
    const requests =
      kind === "MangaWorld"
        ? new Requests("https://example.test")
        : new APIRequests("https://example.test/api");
    // MangaWorld caches pages; the fansub API caches series JSON, read back by title.
    const fetch = async () =>
      kind === "MangaWorld"
        ? requests.page("https://example.test", 60, (html) => html)
        : (await requests.comic("series")).title;
    const body = (title) =>
      Buffer.from(
        kind === "MangaWorld" ? title : JSON.stringify({ comic: { title, chapters: [] } }),
      );
    const pending = [];
    Application.scheduleRequest = () => {
      const value = deferred();
      pending.push(value);
      return value.promise;
    };
    const a = fetch(),
      b = fetch();
    await Promise.resolve();
    assert.equal(pending.length, 1);
    requests.clearCache();
    const c = fetch();
    await Promise.resolve();
    assert.equal(pending.length, 2);
    pending[1].resolve([{ status: 200 }, body("fresh")]);
    assert.equal(await c, "fresh");
    pending[0].resolve([{ status: 200 }, body("old")]);
    assert.deepEqual(await Promise.all([a, b]), ["old", "old"]);
    assert.equal(await fetch(), "fresh");
  });
}

const LAST_FETCH = "last-filter-fetch-2";
for (const broken of ["{broken", "null", '[{"id":5,"value":"wrong"}]']) {
  await test(`invalid persisted filter snapshot recovers: ${broken}`, async () => {
    const filters = new SearchFilters();
    state.set(LAST_FETCH, String(Date.now() / 1000));
    for (const key of [".genres", ".type", ".status", ".sort", ".year"]) state.set(key, "[]");
    state.set(".genres", broken);
    let loads = 0;
    const fetchArchive = async () => {
      loads++;
      return archivePage;
    };
    await filters.load(fetchArchive);
    assert.equal(loads, 1);
    assert.equal(filters.genres.length, 36);
    assert(filters.years.length > 0);
    await filters.load(fetchArchive);
    assert.equal(loads, 1);
  });
}

await test("an unrecognised filter page keeps the saved filters and is never stored", async () => {
  const keys = [".genres", ".type", ".status", ".sort", ".year"];
  const saved = (key) => JSON.stringify([{ id: "saved", value: key }]);
  const weekOld = String(Date.now() / 1000 - 8 * 86_400);
  let page = "<main><h1>Manutenzione</h1></main>";
  const fetchArchive = async () => page;

  const none = new SearchFilters();
  await assert.rejects(none.load(fetchArchive), /filtri/u);
  assert.equal(state.size, 0);

  for (const key of keys) state.set(key, saved(key));
  state.set(LAST_FETCH, weekOld);
  const stale = new SearchFilters();
  await stale.load(fetchArchive);
  assert.deepEqual(stale.genres, [{ id: "saved", value: ".genres" }]);
  assert.equal(state.get(".genres"), saved(".genres"));
  assert.equal(state.get(LAST_FETCH), weekOld, "still due for a refresh");
  // "Aggiorna filtri adesso" must say that it failed.
  await assert.rejects(stale.load(fetchArchive, true), /filtri/u);

  // Empty lists saved as recent by an earlier version are fetched again.
  for (const key of keys) state.set(key, "[]");
  state.set(LAST_FETCH, String(Date.now() / 1000));
  page = archivePage;
  const recovered = new SearchFilters();
  await recovered.load(fetchArchive);
  assert.ok(recovered.sorts.length > 0);
});

await test("diagnostics reject long error pages and recover after failed filter refresh", async () => {
  let html = "<html>Access denied</html>".repeat(100);
  const source = {
    requestManager: {
      clearCache() {},
      fetchText: async () => html,
    },
    loadFilters: async () => {
      throw new Error("offline");
    },
  };
  const menu = new Forms(source);
  const maintenance = menu
    .getSections()[0]
    .items.find((row) => row.id === "maintenance_settings").form;
  const status = () => maintenance.getSections()[0].items.find((row) => row.id === "status").value;
  await maintenance.testSite();
  assert.match(status(), /Risposta inattesa/);
  html = homePage;
  await maintenance.testSite();
  assert.equal(status(), "MangaWorld raggiungibile");
  await maintenance.refreshFilters();
  assert.match(status(), /non riuscito/);
});
