// Network Gateway source sessions (/v1/sources/{id}/fetch) with FlareSolverr renewal.
// Real inbound HTTP, a local origin in place of the TLS leg and a local fake FlareSolverr.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { test } from "node:test";
import { gzipSync } from "node:zlib";

import { detectChallenge, isRealPage } from "../server/network-gateway/challenge.ts";
import { readConfig } from "../server/network-gateway/config.ts";
import { createGateway } from "../server/network-gateway/server.ts";
import { Semaphore, SourceSession } from "../server/network-gateway/session.ts";
import { parseSolverUrl } from "../server/network-gateway/solver.ts";
import {
  imageUrl,
  parseImageRequest,
  parseSourceList,
  parseSourceRequest,
  SOURCE_REGISTRY,
} from "../server/network-gateway/sources.ts";
import { pinnedRequest } from "../server/network-gateway/upstream.ts";

const TOKEN = "b".repeat(64);
const BATCAVE = SOURCE_REGISTRY.batcave;
const SOLVER_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36";
const HOME = await readFile("fixtures/batcave/home-2026-10.html", "utf8");
const CHAPTER_DATA = await readFile("fixtures/batcave/chapter-data-2026-10.json", "utf8");
const CLOUDFLARE = await readFile("fixtures/network-gateway/intermediate.html", "utf8");
const DLE_GUARD = await readFile("fixtures/network-gateway/dle-guard.html", "utf8");
const CHAPTER_API =
  "https://batcave.biz/engine/ajax/controller.php?mod=api&action=reader/getChapterData";

async function listen(t, server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );
  return `http://127.0.0.1:${server.address().port}`;
}

async function readText(incoming) {
  let text = "";
  for await (const chunk of incoming) text += chunk;
  return text;
}

function html(response, body, status = 200, headers = {}) {
  response.writeHead(status, { "content-type": "text/html; charset=utf-8", ...headers });
  response.end(body);
}

function solved({ cookies, page = HOME, status = 200, url = "https://batcave.biz/" } = {}) {
  return {
    status: "ok",
    message: "Challenge not detected!",
    solution: {
      url,
      status,
      headers: {},
      response: page,
      userAgent: SOLVER_UA,
      cookies: cookies ?? [
        { name: "__guard_id", value: "id1", domain: ".batcave.biz", httpOnly: true },
        { name: "__guard_trust", value: "trust1", domain: "batcave.biz" },
        { name: "PHPSESSID", value: "sess1", domain: "batcave.biz" },
        { name: "tracker", value: "x", domain: ".other.example" },
      ],
    },
  };
}

/** A site that serves the DLE guard page unless the request carries the expected trust cookie. */
function guardedSite(trust = () => "trust1") {
  return (incoming, response) => {
    if (!(incoming.headers.cookie ?? "").includes(`__guard_trust=${trust()}`)) {
      return html(response, DLE_GUARD);
    }
    if (incoming.url.startsWith("/engine/ajax/controller.php")) {
      response.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      return response.end(CHAPTER_DATA);
    }
    html(response, HOME);
  };
}

async function setup(
  t,
  { site, solver, env = {}, resolve, now, cooldownMs, httpVersion = "2", sourceTransport } = {},
) {
  const upstreamCalls = [];
  const upstream = await listen(
    t,
    createServer(async (incoming, response) => {
      const body = await readText(incoming);
      upstreamCalls.push({
        method: incoming.method,
        path: incoming.url,
        headers: incoming.headers,
        body,
      });
      await (site ?? guardedSite())(incoming, response, { body, count: upstreamCalls.length });
    }),
  );
  const solverCalls = [];
  let solverUrl;
  if (solver) {
    solverUrl = `${await listen(
      t,
      createServer(async (incoming, response) => {
        const body = JSON.parse(await readText(incoming));
        solverCalls.push({ path: incoming.url, body });
        const answer = await solver(body, solverCalls.length);
        response.writeHead(answer?.status === "error" ? 500 : 200, {
          "content-type": "application/json",
        });
        response.end(JSON.stringify(answer));
      }),
    )}/v1`;
  }
  const transport = {
    resolve: resolve ?? (async () => ["93.184.216.34"]),
    request: (url, options, callback) => {
      // Pinned TLS leg replaced by the local origin; the pinning itself is still checked.
      assert.equal(url.protocol, "https:");
      assert.ok(["batcave.biz", "img.batcave.biz"].includes(url.hostname), url.hostname);
      assert.equal(options.rejectUnauthorized, true);
      assert.equal(options.agent, false);
      options.lookup(url.hostname, {}, (error, address) => {
        assert.ifError(error);
        assert.equal(address, "93.184.216.34");
      });
      return request(
        `${upstream}${url.pathname}${url.search}`,
        { method: options.method, headers: options.headers, signal: options.signal },
        callback,
      );
    },
  };
  const logs = [];
  const gateway = createGateway(
    readConfig({
      GATEWAY_TOKEN: TOKEN,
      GATEWAY_SOURCES: "batcave",
      ...(solverUrl ? { GATEWAY_FLARESOLVERR_URL: solverUrl } : {}),
      ...env,
    }),
    {
      logger: (event) => logs.push(event),
      now,
      cooldownMs,
      sourceTransport,
      // Same exchange contract as the curl transport (tested on its own), over a local origin.
      sourceFetch: (url, init) =>
        pinnedRequest(url, init, transport).then((response) => ({ ...response, httpVersion })),
    },
  );
  const origin = await listen(t, gateway);
  const fetchSource = (envelope, { token = TOKEN, source = "batcave", raw } = {}) =>
    fetch(`${origin}/v1/sources/${source}/fetch`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: raw ?? JSON.stringify(envelope),
    });
  const fetchImage = (envelope, { token = TOKEN, source = "batcave", raw } = {}) =>
    fetch(`${origin}/v1/sources/${source}/image`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: raw ?? JSON.stringify(envelope),
    });
  const get = (path) =>
    fetch(`${origin}${path}`, { headers: { authorization: `Bearer ${TOKEN}` } });
  return { origin, fetchSource, fetchImage, get, upstreamCalls, solverCalls, logs };
}

async function expectError(response, status, code) {
  assert.equal(response.status, status);
  assert.deepEqual(await response.json(), { error: code });
}

const home = { method: "GET", url: "https://batcave.biz/" };

// ---------------------------------------------------------------- T1 registry

test("T1 registry: only configured hosts, methods and paths of the source are accepted", () => {
  const ok = (method, url, extra = {}) => parseSourceRequest(BATCAVE, { method, url, ...extra });
  for (const [method, url] of [
    ["GET", "https://batcave.biz"],
    ["GET", "https://batcave.biz/page/2"],
    ["GET", "https://batcave.biz/comix/"],
    ["POST", "https://batcave.biz/comix/page/3/"],
    ["GET", "https://batcave.biz/search/batman%20%26%20robin"],
    ["GET", "https://batcave.biz/search/batman/page/2/"],
    ["POST", "https://batcave.biz/ComicList/y[from]=2000/y[to]=2010/page/2/"],
    ["GET", "https://batcave.biz/12345-batman-2025.html"],
    ["GET", "https://batcave.biz/12345-batman-2025.html#chapters"],
    ["POST", CHAPTER_API],
  ]) {
    assert.equal(ok(method, url).url.hostname, "batcave.biz", `${method} ${url}`);
  }
  const refused = [
    ["GET", "http://batcave.biz/"],
    ["GET", "https://www.batcave.biz/"],
    ["GET", "https://batcave.biz:8443/"],
    ["GET", "https://user:pass@batcave.biz/"],
    ["GET", "https://93.184.216.34/"],
    ["GET", "https://[2606:2800:220:1::]/"],
    ["GET", "https://batcave.biz.attacker.example/"],
    ["GET", "https://batcave.biz/index.php?do=lostpassword"],
    ["GET", "https://batcave.biz/admin.php"],
    ["GET", "https://batcave.biz/12345-batman.html?x=1"],
    ["GET", CHAPTER_API],
    ["POST", "https://batcave.biz/12345-batman.html"],
    ["PUT", "https://batcave.biz/comix/"],
    ["DELETE", "https://batcave.biz/"],
    ["GET", `https://batcave.biz/search/${"a".repeat(3000)}`],
  ];
  for (const [method, url] of refused) {
    assert.throws(() => ok(method, url), { code: "INVALID_REQUEST" }, `${method} ${url}`);
  }
  assert.throws(() => ok("GET", "https://batcave.biz/", { body: "x" }), {
    code: "INVALID_REQUEST",
  });
  assert.throws(() => ok("GET", "https://batcave.biz/", { solver: { url: "http://x" } }), {
    code: "INVALID_REQUEST",
  });
  assert.throws(() => parseSourceRequest(BATCAVE, null), { code: "INVALID_REQUEST" });
  assert.deepEqual(parseSourceList(" BatCave,batcave "), ["batcave"]);
  assert.deepEqual(parseSourceList(""), []);
  assert.throws(() => parseSourceList("batcave,evil"), /Unknown gateway source/u);
  assert.throws(() => parseSolverUrl("http://flaresolverr:8191/v1?x=1"), /Invalid FlareSolverr/u);
  assert.throws(() => parseSolverUrl("ftp://flaresolverr/v1"), /Invalid FlareSolverr/u);
  assert.equal(parseSolverUrl("http://flaresolverr:8191/v1").host, "flaresolverr:8191");
});

test("T1 HTTP: refused requests never reach the source, allowed ones are forwarded", async (t) => {
  const { fetchSource, upstreamCalls, solverCalls, get } = await setup(t, {
    solver: () => solved(),
  });
  await expectError(
    await fetchSource({ method: "GET", url: "https://evil.example/" }),
    400,
    "INVALID_REQUEST",
  );
  await expectError(
    await fetchSource({ method: "GET", url: "https://batcave.biz/admin.php" }),
    400,
    "INVALID_REQUEST",
  );
  await expectError(await fetchSource(home, { source: "niadd" }), 404, "UNKNOWN_SOURCE");
  await expectError(await fetchSource(home, { token: "c".repeat(64) }), 401, "UNAUTHORIZED");
  await expectError(await fetchSource(null, { raw: "{" }), 400, "INVALID_REQUEST");
  assert.equal(upstreamCalls.length, 0);
  assert.equal(solverCalls.length, 0);

  const response = await fetchSource({
    method: "POST",
    url: CHAPTER_API,
    headers: { "Content-Type": "application/json" },
    body: '{"news_id":"1","chapter_id":"2"}',
  });
  assert.equal(response.status, 200);
  const reply = await response.json();
  assert.deepEqual(Object.keys(reply).sort(), ["body", "headers", "status", "url"]);
  assert.equal(reply.status, 200);
  assert.deepEqual(reply.headers, { "content-type": "application/json; charset=utf-8" });
  assert.equal(reply.body, CHAPTER_DATA);
  const forwarded = upstreamCalls.at(-1);
  assert.equal(forwarded.method, "POST");
  assert.equal(forwarded.path, "/engine/ajax/controller.php?mod=api&action=reader/getChapterData");
  assert.equal(forwarded.body, '{"news_id":"1","chapter_id":"2"}');
  assert.equal(forwarded.headers["content-type"], "application/json");
  assert.equal(forwarded.headers["user-agent"], SOLVER_UA);
  assert.equal(forwarded.headers["sec-fetch-mode"], "navigate");
  assert.equal(forwarded.headers.referer, "https://batcave.biz/");
  assert.equal(forwarded.headers.cookie, "__guard_id=id1; __guard_trust=trust1; PHPSESSID=sess1");

  const status = await (await get("/v1/status")).json();
  assert.deepEqual(status.sources, [
    { id: "batcave", enabled: true, solverConfigured: true, images: true },
  ]);
});

test("T1 status: sources are off unless listed, and the solver is reported separately", async (t) => {
  const { get, fetchSource } = await setup(t, { env: { GATEWAY_SOURCES: "" } });
  assert.deepEqual((await (await get("/v1/status")).json()).sources, [
    { id: "batcave", enabled: false, solverConfigured: false, images: true },
  ]);
  await expectError(await fetchSource(home), 404, "UNKNOWN_SOURCE");
});

// ---------------------------------------------------------------- T2 detection

test("T2 detection: Cloudflare 403, DLE guard interstitial and the real page", () => {
  const inspect = (status, body, headers = { "content-type": "text/html" }) => ({
    status,
    headers,
    body,
  });
  const cloudflare = inspect(403, CLOUDFLARE, {
    "content-type": "text/html; charset=UTF-8",
    server: "cloudflare",
    "cf-ray": "0000000000000000-MXP",
  });
  assert.equal(detectChallenge(BATCAVE, cloudflare), "cloudflare");
  assert.equal(
    detectChallenge(BATCAVE, inspect(200, "", { "cf-mitigated": "challenge" })),
    "cloudflare",
  );
  // A 403 that is not from Cloudflare is an ordinary error, passed to the parsers.
  assert.equal(detectChallenge(BATCAVE, inspect(403, "<title>Forbidden</title>")), undefined);

  assert.ok(Buffer.byteLength(DLE_GUARD) > 17_000 && !DLE_GUARD.includes("<title"));
  assert.equal(detectChallenge(BATCAVE, inspect(200, DLE_GUARD)), "guard");
  // Same shape without the configured marker: no title, only a JavaScript notice.
  const generic =
    "<html><head><script>x()</script></head><noscript>Enable JavaScript</noscript></html>";
  assert.equal(detectChallenge(BATCAVE, inspect(200, generic)), "guard");
  assert.equal(
    detectChallenge(BATCAVE, inspect(404, '<script>fetch("POST", "/_v")</script>')),
    "guard",
  );
  assert.equal(
    detectChallenge(BATCAVE, inspect(200, "", {}), new URL("https://batcave.biz/_c/abc")),
    "guard",
  );

  assert.equal(detectChallenge(BATCAVE, inspect(200, HOME)), undefined);
  assert.equal(
    detectChallenge(BATCAVE, inspect(200, CHAPTER_DATA, { "content-type": "application/json" })),
    undefined,
  );
  assert.equal(isRealPage(BATCAVE, inspect(200, HOME)), true);
  assert.equal(isRealPage(BATCAVE, inspect(200, DLE_GUARD)), false);
  assert.equal(isRealPage(BATCAVE, inspect(403, HOME)), false);
});

// ---------------------------------------------------------------- T3 renewal

test("T3 renewal: ten concurrent requests on a cold session make one solver call", async (t) => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const { fetchSource, solverCalls, upstreamCalls, get, logs } = await setup(t, {
    solver: async () => {
      await gate;
      return solved();
    },
  });
  const pending = Array.from({ length: 10 }, (_, page) =>
    fetchSource({ method: "GET", url: `https://batcave.biz/page/${page + 1}` }),
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  release();
  const responses = await Promise.all(pending);
  assert.deepEqual(
    responses.map(({ status }) => status),
    Array(10).fill(200),
  );
  for (const response of responses) {
    const reply = await response.json();
    assert.match(reply.body, /<title>Read Comics Online for Free \| BatCave\.biz<\/title>/u);
  }
  assert.equal(solverCalls.length, 1);
  assert.deepEqual(solverCalls[0], {
    path: "/v1",
    body: { cmd: "request.get", url: "https://batcave.biz/", maxTimeout: 60_000, waitInSeconds: 5 },
  });
  assert.equal(upstreamCalls.length, 10);
  const metrics = (await (await get("/v1/metrics")).json()).sources.batcave;
  assert.equal(metrics.requests, 10);
  assert.equal(metrics.renewalsOk, 1);
  assert.equal(metrics.renewalsFailed, 0);
  assert.equal(metrics.challenges, 0);
  assert.equal(typeof metrics.renewalAvgMs, "number");
  assert.equal(metrics.cookieAgeSeconds, 0);
  assert.equal(logs.filter(({ event }) => event === "session_renewal").length, 1);
});

test("T3 renewal: an expired session is renewed once for concurrent requests, then retried once", async (t) => {
  let trust = "trust1";
  const { fetchSource, solverCalls, upstreamCalls, get } = await setup(t, {
    site: guardedSite(() => trust),
    solver: (_body, count) =>
      solved({
        cookies: [{ name: "__guard_trust", value: `trust${count}`, domain: "batcave.biz" }],
      }),
  });
  assert.equal((await fetchSource(home)).status, 200);
  trust = "trust2";
  const responses = await Promise.all(
    Array.from({ length: 10 }, () =>
      fetchSource({ method: "GET", url: "https://batcave.biz/comix/" }),
    ),
  );
  assert.deepEqual(
    responses.map(({ status }) => status),
    Array(10).fill(200),
  );
  assert.equal(solverCalls.length, 2);
  const metrics = (await (await get("/v1/metrics")).json()).sources.batcave;
  // Four run at once and meet the challenge; queued ones start with the renewed cookies.
  assert.ok(metrics.challenges >= 1 && metrics.challenges <= 4);
  // One warm request, ten requests, one retry per challenged request.
  assert.equal(upstreamCalls.length, 11 + metrics.challenges);
  assert.equal(metrics.renewalsOk, 2);
});

test("T3 renewal: a request still challenged after renewal fails without a second retry", async (t) => {
  const { fetchSource, solverCalls, upstreamCalls } = await setup(t, {
    site: (_incoming, response) => html(response, DLE_GUARD),
    solver: () => solved(),
  });
  await expectError(await fetchSource(home), 403, "HUMAN_VERIFICATION_REQUIRED");
  assert.equal(solverCalls.length, 1);
  assert.equal(upstreamCalls.length, 2);
});

test("T3 renewal: a page refused after a good renewal starts the cooldown, other pages keep working", async (t) => {
  let clock = 1_000_000;
  const { fetchSource, solverCalls } = await setup(t, {
    now: () => clock,
    site: (incoming, response) =>
      html(response, incoming.url.startsWith("/search/") ? DLE_GUARD : HOME),
    solver: () => solved(),
  });
  const blocked = (page) => ({ method: "GET", url: `https://batcave.biz/search/${page}` });
  await expectError(await fetchSource(blocked(1)), 403, "HUMAN_VERIFICATION_REQUIRED");
  for (const page of [2, 3, 4]) {
    const refused = await fetchSource(blocked(page));
    assert.equal(refused.headers.get("retry-after"), "60");
    await expectError(refused, 503, "SOLVER_COOLDOWN");
    // The session itself is good: the cooldown only stops new renewals.
    assert.equal((await fetchSource(home)).status, 200);
  }
  assert.equal(solverCalls.length, 1);
  clock += 61_000;
  await expectError(await fetchSource(blocked(5)), 403, "HUMAN_VERIFICATION_REQUIRED");
  assert.equal(solverCalls.length, 2);
});

test("T3 renewal: requests waiting for a renewal longer than the fetch timeout are not BUSY", async (t) => {
  let trust = "trust1";
  const { fetchSource, solverCalls } = await setup(t, {
    env: { GATEWAY_FETCH_TIMEOUT_MS: "1000" },
    site: guardedSite(() => trust),
    solver: async (_body, count) => {
      await new Promise((resolve) => setTimeout(resolve, 1_300));
      return solved({
        cookies: [{ name: "__guard_trust", value: `trust${count}`, domain: "batcave.biz" }],
      });
    },
  });
  const burst = async () =>
    (
      await Promise.all(
        Array.from({ length: 8 }, (_, page) =>
          fetchSource({ method: "GET", url: `https://batcave.biz/page/${page + 1}` }),
        ),
      )
    ).map(({ status }) => status);
  assert.deepEqual(await burst(), Array(8).fill(200), "cold session");
  assert.equal(solverCalls.length, 1);
  trust = "trust2";
  assert.deepEqual(await burst(), Array(8).fill(200), "expired session");
  assert.equal(solverCalls.length, 2);
});

test("T3 renewal: requests waiting for a renewal stay bounded", async () => {
  const closing = new AbortController();
  const session = new SourceSession(BATCAVE, {
    transport: async () => assert.fail("no request before the renewal"),
    solver: (_url, _wait, signal) =>
      new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(new Error())),
      ),
    renewalGate: new Semaphore(1, 16),
    fetchTimeoutMs: 10_000,
    signal: closing.signal,
  });
  const request = { method: "GET", url: new URL("https://batcave.biz/"), headers: {}, body: null };
  // Four slots and a queue of 32, as for ordinary requests.
  const waiting = Array.from({ length: 36 }, () =>
    session.fetch(request).catch(({ code }) => code),
  );
  await assert.rejects(session.fetch(request), { code: "BUSY" });
  closing.abort();
  assert.deepEqual(new Set(await Promise.all(waiting)), new Set(["SOLVER_UNAVAILABLE"]));
});

test("T3 renewal: a client that gives up does not stop the renewal the next request uses", async (t) => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const { origin, fetchSource, solverCalls } = await setup(t, {
    solver: async () => {
      await gate;
      return solved();
    },
  });
  const abandoned = fetch(`${origin}/v1/sources/batcave/fetch`, {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify(home),
    signal: AbortSignal.timeout(100),
  });
  await assert.rejects(abandoned, { name: "TimeoutError" });
  release();
  assert.equal((await fetchSource(home)).status, 200);
  assert.equal(solverCalls.length, 1);
});

test("T3 cookies: the WebDriver field `expiry` returned by FlareSolverr is honoured", async (t) => {
  let clock = 1_800_000_000_000;
  const { fetchSource, upstreamCalls } = await setup(t, {
    now: () => clock,
    site: (_incoming, response) => html(response, HOME),
    solver: () =>
      solved({
        cookies: [
          { name: "short", value: "1", domain: "batcave.biz", expiry: clock / 1_000 + 60 },
          { name: "older", value: "2", domain: "batcave.biz", expires: clock / 1_000 + 60 },
          { name: "session", value: "3", domain: "batcave.biz", expires: "-1" },
        ],
      }),
  });
  await fetchSource(home);
  assert.equal(upstreamCalls.at(-1).headers.cookie, "short=1; older=2; session=3");
  clock += 61_000;
  await fetchSource(home);
  assert.equal(upstreamCalls.at(-1).headers.cookie, "session=3");
});

test("T3 renewal: a warm-up that returns the interstitial is a false success and is rejected", async (t) => {
  let clock = 1_000_000;
  const { fetchSource, solverCalls, upstreamCalls, get } = await setup(t, {
    now: () => clock,
    // FlareSolverr without waitInSeconds: status ok, HTTP 200, DLE guard page, one cookie.
    solver: (_body, count) =>
      count === 1
        ? solved({
            page: DLE_GUARD,
            cookies: [{ name: "g3d8a14111bda", value: "1", domain: "batcave.biz" }],
          })
        : solved(),
  });
  await expectError(await fetchSource(home), 403, "HUMAN_VERIFICATION_REQUIRED");
  assert.equal(upstreamCalls.length, 0);

  // Cooldown: no solver call for 60 s, the error says when to retry.
  clock += 30_000;
  const cooling = await fetchSource(home);
  assert.equal(cooling.headers.get("retry-after"), "30");
  await expectError(cooling, 503, "SOLVER_COOLDOWN");
  assert.equal(solverCalls.length, 1);

  clock += 31_000;
  assert.equal((await fetchSource(home)).status, 200);
  assert.equal(solverCalls.length, 2);
  const metrics = (await (await get("/v1/metrics")).json()).sources.batcave;
  assert.equal(metrics.renewalsFailed, 1);
  assert.equal(metrics.renewalsOk, 1);
});

test("T3 renewal: FlareSolverr errors, wrong warm-up URLs and an unreachable solver", async (t) => {
  const failing = await setup(t, {
    solver: (_body, count) =>
      count === 1
        ? { status: "error", message: "Error solving the challenge. Timeout after 60.0 seconds." }
        : solved({ url: "https://elsewhere.example/" }),
    cooldownMs: 0,
  });
  await expectError(await failing.fetchSource(home), 403, "HUMAN_VERIFICATION_REQUIRED");
  await expectError(await failing.fetchSource(home), 403, "HUMAN_VERIFICATION_REQUIRED");
  assert.equal(failing.solverCalls.length, 2);
  assert.equal(failing.upstreamCalls.length, 0);

  const closed = createServer();
  closed.listen(0, "127.0.0.1");
  await once(closed, "listening");
  const port = closed.address().port;
  await new Promise((resolve) => closed.close(resolve));
  const unreachable = await setup(t, {
    env: { GATEWAY_FLARESOLVERR_URL: `http://127.0.0.1:${port}/v1` },
  });
  await expectError(await unreachable.fetchSource(home), 503, "SOLVER_UNAVAILABLE");
});

test("T3 without a solver: a challenge is HUMAN_VERIFICATION_REQUIRED and nothing is renewed", async (t) => {
  const { fetchSource, upstreamCalls } = await setup(t, {
    site: (_incoming, response) =>
      html(response, CLOUDFLARE, 403, { server: "cloudflare", "cf-ray": "1-MXP" }),
  });
  await expectError(await fetchSource(home), 403, "HUMAN_VERIFICATION_REQUIRED");
  assert.equal(upstreamCalls.length, 1);
  assert.equal(upstreamCalls[0].headers["user-agent"], "TascabileNetworkGateway/1");
  assert.equal(upstreamCalls[0].headers.cookie, undefined);
});

// ---------------------------------------------------------------- T4 security

test("T4 SSRF: private and special addresses of the source host are refused before connecting", async (t) => {
  for (const address of ["10.0.0.8", "127.0.0.1", "169.254.169.254", "::1", "fd00::1"]) {
    const { fetchSource, upstreamCalls } = await setup(t, {
      resolve: async () => [address],
      solver: () => solved(),
    });
    await expectError(await fetchSource(home), 403, "ACCESS_DENIED");
    assert.equal(upstreamCalls.length, 0, address);
  }
});

test("T4 redirects: same source at most three hops, other hosts refused, /_c is a verification", async (t) => {
  const hops = {
    "/page/1": "/page/2",
    "/page/2": "https://batcave.biz/comix/",
    "/page/3": "https://evil.example/",
    "/page/4": "http://batcave.biz/",
    "/page/5": "/page/6",
    "/page/6": "/page/7",
    "/page/7": "/page/8",
    "/page/8": "/page/9",
    "/page/10": "/_c/check",
  };
  let trust = "trust1";
  const { fetchSource, solverCalls } = await setup(t, {
    solver: () => solved(),
    site: (incoming, response) => {
      const location = hops[incoming.url];
      if (location && !(incoming.url === "/page/10" && trust === "done")) {
        if (incoming.url === "/page/10") trust = "done";
        response.writeHead(302, { location });
        return response.end();
      }
      return guardedSite()(incoming, response);
    },
  });
  const page = (n) => fetchSource({ method: "GET", url: `https://batcave.biz/page/${n}` });
  const followed = await page(1);
  assert.equal(followed.status, 200);
  assert.equal((await followed.json()).url, "https://batcave.biz/comix/");
  await expectError(await page(3), 502, "UPSTREAM_REDIRECT");
  await expectError(await page(4), 502, "UPSTREAM_REDIRECT");
  await expectError(await page(5), 502, "UPSTREAM_REDIRECT");
  assert.equal(solverCalls.length, 1);
  // The guard redirect counts as a challenge: one renewal, then the retry succeeds.
  assert.equal((await page(10)).status, 200);
  assert.equal(solverCalls.length, 2);
});

test("T4 isolation: no Set-Cookie, cookies or internal headers reach the client or the logs", async (t) => {
  const { fetchSource, upstreamCalls, logs, get } = await setup(t, {
    solver: () => solved(),
    site: (incoming, response) => {
      if (!(incoming.headers.cookie ?? "").includes("__guard_trust=trust1")) {
        return html(response, DLE_GUARD);
      }
      html(response, HOME, 200, {
        "set-cookie": ["PHPSESSID=rotated; Path=/; HttpOnly", "__guard_id=; Max-Age=0"],
        "x-internal": "secret",
        "cf-ray": "1-MXP",
      });
    },
  });
  const response = await fetchSource({
    method: "GET",
    url: "https://batcave.biz/12345-batman-2025.html",
    headers: {
      Cookie: "client=1",
      Authorization: "Bearer leak",
      "X-Forwarded-For": "10.0.0.1",
      Host: "evil.example",
      Referer: "https://evil.example/",
      "X-Requested-With": "XMLHttpRequest",
    },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("set-cookie"), null);
  const reply = await response.json();
  assert.equal(reply.body, HOME);
  delete reply.body;
  assert.doesNotMatch(JSON.stringify(reply), /rotated|sess1|trust1|secret|cf-ray/u);
  assert.deepEqual(Object.keys(reply.headers), ["content-type"]);
  const sent = upstreamCalls.at(-1).headers;
  assert.equal(sent.authorization, undefined);
  assert.equal(sent["x-forwarded-for"], undefined);
  assert.equal(sent.referer, "https://batcave.biz/");
  assert.equal(sent["x-requested-with"], "XMLHttpRequest");
  assert.doesNotMatch(sent.cookie, /client=1/u);
  assert.equal(sent.host.startsWith("127.0.0.1:"), true);

  // The jar follows the source's own Set-Cookie: rotated value kept, deleted cookie gone.
  await fetchSource(home);
  assert.equal(upstreamCalls.at(-1).headers.cookie, "__guard_trust=trust1; PHPSESSID=rotated");

  await get("/v1/metrics");
  const serialized = JSON.stringify(logs);
  assert.doesNotMatch(serialized, /batcave\.biz\/|12345|trust1|rotated|bbbbbbbb|Bearer/u);
  assert.ok(logs.some(({ event, source }) => event === "source_fetch" && source === "batcave"));
});

test("T4 responses: size limit, binary types and compressed bodies", async (t) => {
  const big = "x".repeat(4 * 1024 * 1024 + 1);
  const { fetchSource } = await setup(t, {
    solver: () => solved(),
    site: (incoming, response) => {
      if (incoming.url === "/page/2") return html(response, big);
      if (incoming.url === "/page/3") {
        response.writeHead(200, { "content-type": "image/webp" });
        return response.end(Buffer.alloc(64));
      }
      if (incoming.url === "/page/4") {
        response.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" });
        return response.end(gzipSync(HOME));
      }
      if (incoming.url === "/page/5") {
        response.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" });
        return response.end(gzipSync(big));
      }
      if (incoming.url === "/page/6") return html(response, "<title>Not found</title>", 404);
      return guardedSite()(incoming, response);
    },
  });
  const page = (n) => fetchSource({ method: "GET", url: `https://batcave.biz/page/${n}` });
  await expectError(await page(2), 413, "UPSTREAM_TOO_LARGE");
  await expectError(await page(3), 502, "UPSTREAM_INVALID");
  const compressed = await (await page(4)).json();
  assert.equal(compressed.body, HOME);
  await expectError(await page(5), 413, "UPSTREAM_TOO_LARGE");
  // Ordinary statuses of the site are data for the parsers, not gateway errors.
  const missing = await page(6);
  assert.equal(missing.status, 200);
  assert.equal((await missing.json()).status, 404);
});

test("T4 envelope: oversized, chunked or non-JSON bodies are refused before authentication", async (t) => {
  const { origin } = await setup(t, { solver: () => solved() });
  const post = (body, headers = {}) =>
    fetch(`${origin}/v1/sources/batcave/fetch`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...headers },
      body,
    });
  await expectError(await post("x".repeat(70 * 1024)), 400, "INVALID_REQUEST");
  await expectError(
    await post(JSON.stringify(home), { "content-type": "text/plain" }),
    400,
    "INVALID_REQUEST",
  );
  await expectError(
    await fetch(`${origin}/v1/status`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}` },
      body: "{}",
    }),
    400,
    "INVALID_REQUEST",
  );
});

test("headers: Origin only with POST; after an HTTP/1.1 fallback, navigation headers are dropped once", async (t) => {
  const plain = await setup(t, { solver: () => solved() });
  await plain.fetchSource(home);
  assert.equal(plain.upstreamCalls.at(-1).headers.origin, undefined);
  assert.equal(plain.upstreamCalls.at(-1).headers["sec-fetch-mode"], "navigate");
  await plain.fetchSource({ method: "POST", url: "https://batcave.biz/comix/", body: "a=b" });
  assert.equal(plain.upstreamCalls.at(-1).headers.origin, "https://batcave.biz");

  // Over HTTP/1.1 Cloudflare refuses navigation headers: one repeat without them, no renewal.
  const fallback = await setup(t, {
    httpVersion: "1.1",
    solver: () => solved(),
    site: (incoming, response) => {
      if (incoming.headers["sec-fetch-mode"]) {
        return html(response, CLOUDFLARE, 403, { server: "cloudflare", "cf-ray": "1-MXP" });
      }
      return guardedSite()(incoming, response);
    },
  });
  assert.equal((await fallback.fetchSource(home)).status, 200);
  assert.equal(fallback.solverCalls.length, 1);
  assert.equal(fallback.upstreamCalls.length, 2);
  assert.equal(fallback.upstreamCalls[1].headers["sec-fetch-mode"], undefined);
});

test("status reports the source transport only when sources are enabled", async (t) => {
  const on = await setup(t, { sourceTransport: "curl 8.14.1 OpenSSL/3.5.9" });
  assert.equal(
    (await (await on.get("/v1/status")).json()).sourceTransport,
    "curl 8.14.1 OpenSSL/3.5.9",
  );
  const off = await setup(t, {
    sourceTransport: "curl 8.14.1 OpenSSL/3.5.9",
    env: { GATEWAY_SOURCES: "" },
  });
  assert.equal((await (await off.get("/v1/status")).json()).sourceTransport, null);
});

// ---------------------------------------------------------------- T7 images

const PAGE_IMAGE =
  "https://img.batcave.biz/img/34/33758/276264/1-c494ef7b937de3961685f9bd638ffada.jpg?s=6Lzo3pHI5KfcV6ZBmJwARg";
const COVER = "https://batcave.biz/uploads/posts/hd/33758.webp";
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(512, 7)]);

/** Images answer only with the trust cookie, like the pages. */
function imageSite(extra) {
  return (incoming, response) => {
    if (extra && extra(incoming, response)) return;
    const trusted = (incoming.headers.cookie ?? "").includes("__guard_trust=trust1");
    if (incoming.url.startsWith("/img/") || incoming.url.startsWith("/uploads/")) {
      if (!trusted) return html(response, DLE_GUARD);
      response.writeHead(200, { "content-type": "image/jpeg" });
      return response.end(JPEG);
    }
    return guardedSite()(incoming, response);
  };
}

test("T7 registry: only the image hosts and paths of the source", () => {
  assert.equal(imageUrl(BATCAVE, PAGE_IMAGE)?.href, PAGE_IMAGE);
  assert.equal(imageUrl(BATCAVE, COVER)?.href, COVER);
  for (const bad of [
    "http://img.batcave.biz/img/34/33758/276264/1-c494ef7b937de3961685f9bd638ffada.jpg",
    "https://img.batcave.biz:8443/img/34/33758/276264/1-c494ef7b937de3961685f9bd638ffada.jpg",
    "https://evil.example/img/34/33758/276264/1-c494ef7b937de3961685f9bd638ffada.jpg",
    "https://img.batcave.biz/etc/passwd",
    "https://batcave.biz/uploads/../engine/ajax/controller.php",
    "https://batcave.biz/uploads/posts/a.html",
    "https://batcave.biz/33758-batman-2025.html",
    "https://user:pw@batcave.biz/uploads/a.webp",
    "https://93.184.216.34/uploads/a.webp",
    42,
  ]) {
    assert.equal(imageUrl(BATCAVE, bad), undefined, String(bad));
  }
  assert.throws(
    () => parseImageRequest(BATCAVE, { url: COVER, method: "GET" }),
    /INVALID_REQUEST/u,
  );
  assert.throws(() => parseImageRequest(BATCAVE, [COVER]), /INVALID_REQUEST/u);
  assert.equal(parseImageRequest(BATCAVE, { url: COVER }).href, COVER);
});

test("T7 image: bytes with the session cookies, a cold session renewed once", async (t) => {
  const { fetchImage, upstreamCalls, solverCalls, logs, get } = await setup(t, {
    solver: () => solved(),
    site: imageSite(),
  });
  const response = await fetchImage({ url: PAGE_IMAGE });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/jpeg");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.ok(Buffer.from(await response.arrayBuffer()).equals(JPEG));
  assert.equal(solverCalls.length, 1);
  const call = upstreamCalls.at(-1);
  assert.equal(
    call.path,
    "/img/34/33758/276264/1-c494ef7b937de3961685f9bd638ffada.jpg?s=6Lzo3pHI5KfcV6ZBmJwARg",
  );
  assert.match(call.headers.cookie, /__guard_trust=trust1/u);
  assert.equal(call.headers["user-agent"], SOLVER_UA);
  assert.equal(call.headers["sec-fetch-dest"], "image");
  assert.equal(call.headers.referer, "https://batcave.biz/");
  // Covers use the same route.
  const cover = await fetchImage({ url: COVER });
  assert.equal(cover.status, 200);
  assert.equal(solverCalls.length, 1, "the warm session is reused");
  const metrics = await (await get("/v1/metrics")).json();
  assert.equal(metrics.sources.batcave.images, 2);
  assert.ok(logs.some((event) => event.event === "source_image" && event.result === "OK"));
  assert.ok(!JSON.stringify(logs).includes("trust1"), "no cookies in the logs");
});

test("T7 image: refused URLs never reach the source; errors are JSON", async (t) => {
  const { fetchImage, upstreamCalls } = await setup(t, {
    solver: () => solved(),
    site: imageSite((incoming, response) => {
      if (incoming.url.startsWith("/uploads/text.webp")) {
        html(response, "<html>not an image</html>");
        return true;
      }
      if (incoming.url.startsWith("/uploads/missing.webp")) {
        response.writeHead(404, { "content-type": "text/html" });
        response.end("<title>404</title>");
        return true;
      }
      if (incoming.url.startsWith("/uploads/big.webp")) {
        response.writeHead(200, { "content-type": "image/webp" });
        response.end(Buffer.alloc(12 * 1024 * 1024 + 1));
        return true;
      }
      return false;
    }),
  });
  await expectError(
    await fetchImage({ url: "https://evil.example/a.jpg" }),
    400,
    "INVALID_REQUEST",
  );
  await expectError(await fetchImage({ url: COVER, extra: 1 }), 400, "INVALID_REQUEST");
  assert.equal(upstreamCalls.length, 0, "nothing reached the source");
  await expectError(
    await fetchImage({ url: COVER }, { token: "c".repeat(64) }),
    401,
    "UNAUTHORIZED",
  );
  await expectError(await fetchImage({ url: COVER }, { source: "nope" }), 404, "UNKNOWN_SOURCE");
  await expectError(
    await fetchImage({ url: "https://batcave.biz/uploads/text.webp" }),
    502,
    "UPSTREAM_INVALID",
  );
  await expectError(
    await fetchImage({ url: "https://batcave.biz/uploads/missing.webp" }),
    404,
    "NOT_FOUND",
  );
  await expectError(
    await fetchImage({ url: "https://batcave.biz/uploads/big.webp" }),
    413,
    "UPSTREAM_TOO_LARGE",
  );
});

test("T7 image: still challenged after renewal, or no solver, is HUMAN_VERIFICATION_REQUIRED", async (t) => {
  const always = await setup(t, {
    solver: () =>
      solved({ cookies: [{ name: "__guard_trust", value: "stale", domain: "batcave.biz" }] }),
    site: imageSite(),
  });
  await expectError(
    await always.fetchImage({ url: PAGE_IMAGE }),
    403,
    "HUMAN_VERIFICATION_REQUIRED",
  );
  assert.equal(always.solverCalls.length, 1, "one renewal, one retry, no loop");
  const bare = await setup(t, { site: imageSite() });
  await expectError(await bare.fetchImage({ url: PAGE_IMAGE }), 403, "HUMAN_VERIFICATION_REQUIRED");
});
