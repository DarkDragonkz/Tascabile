import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { test } from "node:test";

import { validateCatalog } from "../server/network-gateway/catalog.ts";
import {
  MAX_BODY_BYTES,
  parseCatalogTemplate,
  readConfig,
} from "../server/network-gateway/config.ts";
import { isPublicAddress } from "../server/network-gateway/https-provider.ts";
import { createGateway } from "../server/network-gateway/server.ts";

const TOKEN = "a".repeat(64);
const CATALOG = "/v1/juinjutsu/catalog?page=";
const TEMPLATE = "https://catalog.example.org/api/reader/comics/page/{page}";
const FULL_CATALOG = await readFile("fixtures/juinjutsu/comics-page-1.json", "utf8");
const INTERMEDIATE = await readFile("fixtures/network-gateway/intermediate.html", "utf8");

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

function json(response, status, body, headers = {}) {
  response.writeHead(status, { "content-type": "application/json", ...headers });
  response.end(body);
}

async function start(t, respond, overrides = {}) {
  const calls = [];
  const logs = [];
  const upstream = await listen(
    t,
    createServer((incoming, response) => {
      calls.push({ path: incoming.url, headers: incoming.headers });
      respond(incoming, response, calls.length);
    }),
  );
  const gateway = createGateway(
    readConfig({
      GATEWAY_TOKEN: TOKEN,
      GATEWAY_CATALOG_URL: TEMPLATE,
      ...overrides.config,
    }),
    {
      resolve: overrides.resolve ?? (async () => ["93.184.216.34"]),
      logger: (event) => logs.push(event),
      request: (url, options, callback) => {
        // Replace the TLS leg with a local HTTP origin. Exercise the real inbound HTTP server,
        // outbound streaming, timeout signal, validation, metrics, and cache.
        assert.equal(url.origin, "https://catalog.example.org");
        assert.equal(options.rejectUnauthorized, true);
        assert.equal(options.agent, false);
        assert.equal(options.autoSelectFamily, false);
        options.lookup(url.hostname, {}, (error, address, family) => {
          assert.ifError(error);
          assert.equal(address, "93.184.216.34");
          assert.equal(family, 4);
        });
        return request(
          `${upstream}${url.pathname}`,
          {
            headers: options.headers,
            method: options.method,
            signal: options.signal,
          },
          callback,
        );
      },
    },
  );
  const origin = await listen(t, gateway);
  const get = (path, headers) =>
    fetch(`${origin}${path}`, {
      headers: { Authorization: `Bearer ${TOKEN}`, ...headers },
    });
  return { origin, get, calls, logs };
}

async function expectError(response, status, code) {
  assert.equal(response.status, status);
  assert.deepEqual(await response.json(), { error: code });
  assert.equal(response.headers.get("cache-control"), "no-store");
}

test("catalog configuration accepts one exact HTTPS template and rejects arbitrary URLs", () => {
  assert.deepEqual(parseCatalogTemplate(TEMPLATE), {
    origin: "https://catalog.example.org",
    pathPrefix: "/api/reader/comics/page",
  });
  for (const value of [
    "http://catalog.example.org/page/{page}",
    "https://127.0.0.1/catalog/{page}",
    "https://[::1]/catalog/{page}",
    "https://service.local/catalog/{page}",
    "https://user@catalog.example.org/catalog/{page}",
    "https://catalog.example.org/catalog/../{page}",
    "https://catalog.example.org/catalog/{page}?a=b",
  ])
    assert.throws(() => parseCatalogTemplate(value), /Invalid gateway catalog template/u);
  assert.throws(() => readConfig({ GATEWAY_TOKEN: "short" }), /Invalid gateway token/u);
  assert.throws(
    () => readConfig({ GATEWAY_TOKEN: TOKEN, GATEWAY_TOKEN_FILE: "unused" }),
    /one gateway token/u,
  );
  assert.throws(
    () => readConfig({ GATEWAY_TOKEN: TOKEN, GATEWAY_TIMEOUT_MS: "0" }),
    /Invalid numeric/u,
  );
});

test("outbound validation rejects private, mapped and special addresses", () => {
  for (const ip of [
    "10.2.3.4",
    "172.16.2.3",
    "192.168.0.1",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "168.63.129.16",
    "::1",
    "::ffff:127.0.0.1",
    "fd00::1",
    "fe80::1",
    "2001:db8::1",
    "3fff::1",
    "invalid",
  ])
    assert.equal(isPublicAddress(ip), false, ip);
  assert.equal(isPublicAddress("93.184.216.34"), true);
  assert.equal(isPublicAddress("2606:4700:4700::1111"), true);
});

test("FoOlSlide response validation projects only expected fields and removes untrusted covers", () => {
  const clean = JSON.parse(validateCatalog(FULL_CATALOG));
  assert.equal(clean.comics.length, 30);
  assert.equal(clean.comics[0].stub, "coppelion");
  assert.match(clean.comics[0].thumb_url, /\/thumb_coppelion\.png$/u);
  assert.deepEqual(JSON.parse(validateCatalog('{"comics":[]}')), { comics: [] });
  const payload = {
    comics: [
      {
        id: 1,
        name: "Serie",
        stub: "série",
        thumb_url: "https://foreign.example.org/x.png",
        secret: "discard",
      },
    ],
  };
  assert.deepEqual(JSON.parse(validateCatalog(JSON.stringify(payload))), {
    comics: [{ id: 1, name: "Serie", stub: "série" }],
  });
  for (const value of [
    "{}",
    "null",
    "{malformed",
    '{"comics":[{}]}',
    '{"comics":[{"id":1,"stub":"a","name":"A","adult":"9"}]}',
  ]) {
    assert.throws(() => validateCatalog(value), { code: "UPSTREAM_INVALID" });
  }
});

test("HTTP health and authenticated status remain usable with the provider disabled", async (t) => {
  const { origin, get, calls } = await start(t, () => assert.fail("unexpected upstream"), {
    config: { GATEWAY_CATALOG_URL: "" },
  });
  assert.deepEqual(await (await fetch(`${origin}/healthz`)).json(), { ok: true });
  assert.equal((await fetch(`${origin}/healthz`, { method: "HEAD" })).status, 200);
  await expectError(await fetch(`${origin}/v1/status`), 401, "UNAUTHORIZED");
  await expectError(
    await get("/v1/status", { Authorization: `Bearer ${"b".repeat(64)}` }),
    401,
    "UNAUTHORIZED",
  );
  assert.deepEqual(await (await get("/v1/status")).json(), {
    ok: true,
    catalogEnabled: false,
    sources: [{ id: "batcave", enabled: false, solverConfigured: false, images: true }],
    sourceTransport: null,
  });
  await expectError(await get(`${CATALOG}1`), 503, "CATALOG_DISABLED");
  assert.equal(calls.length, 0);
});

test("HTTP rejects unexpected methods, unknown routes and invalid page arguments", async (t) => {
  const { origin, get, calls } = await start(t, () => assert.fail("unexpected upstream"));
  await expectError(await get("/v1/unknown"), 404, "NOT_FOUND");
  await expectError(
    await fetch(`${origin}/v1/status`, { method: "POST", body: "ignored" }),
    400,
    "INVALID_REQUEST",
  );
  for (const value of ["0", "21", "01", "1&page=2", "https://example.org", "x".repeat(200)]) {
    await expectError(await get(`${CATALOG}${value}`), 400, "INVALID_REQUEST");
  }
  assert.equal(calls.length, 0);
});

test("mixed public and private DNS replies are denied before a connection", async (t) => {
  const { get, calls, logs } = await start(t, () => assert.fail("unexpected upstream"), {
    resolve: async () => ["93.184.216.34", "fd00::1"],
  });
  await expectError(await get(`${CATALOG}1`), 403, "ACCESS_DENIED");
  assert.equal(calls.length, 0);
  assert.deepEqual(Object.keys(logs[0]).sort(), ["elapsedMs", "event", "result", "status"]);
});

test("HTTP gateway coalesces and caches only validated data; restart clears the cache", async (t) => {
  const respond = (_incoming, response) =>
    setTimeout(
      () => json(response, 200, FULL_CATALOG, { "set-cookie": "provider_session=fake-test-value" }),
      70,
    );
  const first = await start(t, respond);
  const outgoing = await Promise.all(
    Array.from({ length: 5 }, () =>
      first.get(`${CATALOG}1`, {
        Cookie: "client_session=fake-client-value",
        "X-Untrusted": "ignore",
      }),
    ),
  );
  for (const response of outgoing) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal((await response.json()).comics.length, 30);
  }
  await (await first.get(`${CATALOG}1`)).arrayBuffer();
  assert.equal(first.calls.length, 1);
  for (const header of ["authorization", "cookie", "x-untrusted"])
    assert.equal(first.calls[0].headers[header], undefined);
  const metrics = await (await first.get("/v1/metrics")).json();
  assert.equal(metrics.cacheHits, 1);
  assert.equal(metrics.coalesced, 4);
  assert.equal(metrics.attempts, 1);
  assert.equal(metrics.inFlight, 0);
  assert.doesNotMatch(JSON.stringify(first.logs), /fake-|authorization|catalog\.example\.org/u);
  assert.equal(JSON.stringify(first.logs).includes(TOKEN), false);

  const restarted = await start(t, respond);
  await (await restarted.get(`${CATALOG}1`)).arrayBuffer();
  assert.equal(restarted.calls.length, 1);
});

test("HTTP gateway rejects oversized, redirected, invalid and denied upstream responses", async (t) => {
  const { get, calls } = await start(t, (incoming, response, count) => {
    switch (incoming.url.split("/").at(-1)) {
      case "1":
        return json(response, 200, count === 1 ? "{malformed" : '{"comics":[]}');
      case "2":
        return json(response, 302, "", { location: "http://127.0.0.1/restricted" });
      case "3":
        return json(response, 403, "blocked");
      case "4":
        return json(response, 500, "internal detail");
      case "5":
        return json(response, 200, INTERMEDIATE, { "content-type": "text/html" });
      case "6":
        return json(response, 403, "blocked", { "cf-mitigated": "challenge" });
      case "7":
        return json(response, 200, "x".repeat(MAX_BODY_BYTES + 1));
      case "8":
        return json(response, 200, "<title>Maintenance</title>", { "content-type": "text/html" });
      default:
        assert.fail("unexpected upstream route");
    }
  });
  await expectError(await get(`${CATALOG}1`), 502, "UPSTREAM_INVALID");
  assert.deepEqual(await (await get(`${CATALOG}1`)).json(), { comics: [] });
  await expectError(await get(`${CATALOG}2`), 502, "UPSTREAM_REDIRECT");
  await expectError(await get(`${CATALOG}3`), 403, "ACCESS_DENIED");
  await expectError(await get(`${CATALOG}4`), 502, "UPSTREAM_UNAVAILABLE");
  await expectError(await get(`${CATALOG}5`), 403, "HUMAN_VERIFICATION_REQUIRED");
  await expectError(await get(`${CATALOG}6`), 403, "HUMAN_VERIFICATION_REQUIRED");
  await expectError(await get(`${CATALOG}7`), 502, "UPSTREAM_INVALID");
  await expectError(await get(`${CATALOG}8`), 502, "UPSTREAM_INVALID");
  assert.equal(calls.length, 9);
});

test("provider retries transient failures once, times out within the configured budget, and honors upstream limits", async (t) => {
  const { get, calls } = await start(
    t,
    (incoming, response, count) => {
      if (incoming.url.endsWith("/1"))
        return json(response, count === 1 ? 503 : 200, '{"comics":[]}');
      if (incoming.url.endsWith("/3")) return json(response, 429, "", { "retry-after": "60" });
      // Keep page 2 hanging until the provider cancels it.
    },
    { config: { GATEWAY_TIMEOUT_MS: "700" } },
  );
  assert.deepEqual(await (await get(`${CATALOG}1`)).json(), { comics: [] });
  assert.equal(calls.length, 2);
  await expectError(await get(`${CATALOG}2`), 504, "UPSTREAM_TIMEOUT");
  const limited = await get(`${CATALOG}3`);
  assert.equal(limited.headers.get("retry-after"), "60");
  await expectError(limited, 503, "UPSTREAM_RATE_LIMITED");
  await expectError(await get(`${CATALOG}4`), 503, "UPSTREAM_RATE_LIMITED");
  assert.equal(calls.length, 4);
});

test(
  "gateway bounds simultaneous distinct pages and unauthenticated request rate",
  { timeout: 10_000 },
  async (t) => {
    let accepted;
    const fourCalls = new Promise((resolve) => {
      accepted = resolve;
    });
    const active = [];
    const { origin, get, calls } = await start(t, (_incoming, response, count) => {
      active.push(response);
      if (count === 4) accepted();
    });
    const pending = Array.from({ length: 4 }, (_, index) => get(`${CATALOG}${index + 1}`));
    await fourCalls;
    try {
      await expectError(await get(`${CATALOG}5`), 503, "BUSY");
      assert.equal(calls.length, 4);
    } finally {
      for (const response of active) json(response, 200, '{"comics":[]}');
      await Promise.all(pending.map(async (response) => (await response).arrayBuffer()));
    }
    for (let index = 0; index < 10; index++) {
      await expectError(await fetch(`${origin}/v1/status`), 401, "UNAUTHORIZED");
    }
    await expectError(await fetch(`${origin}/v1/status`), 429, "RATE_LIMITED");
    assert.equal((await get("/v1/status")).status, 200);
  },
);
