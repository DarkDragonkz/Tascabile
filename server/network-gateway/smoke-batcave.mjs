// Read-only smoke test of BatCave through a running Network Gateway, to run on the server.
//
//   node smoke-batcave.mjs
//
// Environment (all optional):
//   SMOKE_GATEWAY      gateway base URL         default http://127.0.0.1:8787 (loopback)
//   SMOKE_TOKEN_FILE   file with the token      default ./.env.gateway-token
//   SMOKE_SOLVER       FlareSolverr endpoint    default http://127.0.0.1:8191/v1
//   SMOKE_QUERY        search text              default batman
//
// Output: statuses, titles, timings, counts, host names and cookie NAMES with their lifetime.
// Never cookie values, the token or full page URLs.
import { readFileSync } from "node:fs";

const gateway = (process.env.SMOKE_GATEWAY ?? "http://127.0.0.1:8787").replace(/\/$/u, "");
const solverUrl = process.env.SMOKE_SOLVER ?? "http://127.0.0.1:8191/v1";
const query = process.env.SMOKE_QUERY ?? "batman";
const BASE = "https://batcave.biz";

let token;
try {
  token = readFileSync(process.env.SMOKE_TOKEN_FILE ?? ".env.gateway-token", "utf8").trim();
} catch {
  console.error("Token file unreadable: set SMOKE_TOKEN_FILE (sudo may be needed).");
  process.exit(2);
}
if (!/^[\da-f]{64}$/iu.test(token)) {
  console.error("The token file does not hold a 64-character hexadecimal token.");
  process.exit(2);
}

const results = [];
function report(step, fields) {
  results.push({ step, ...fields });
  console.log(
    `${step.padEnd(28)} ${Object.entries(fields)
      .map(([k, v]) => `${k}=${v}`)
      .join("  ")}`,
  );
}

const title = (html) =>
  /<title>([^<]*)<\/title>/iu.exec(html)?.[1]?.trim().slice(0, 80) ?? "(no title)";
const host = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return "(invalid)";
  }
};

async function api(path, init = {}) {
  const started = performance.now();
  const response = await fetch(`${gateway}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, ...init.headers },
    signal: AbortSignal.timeout(120_000),
  });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data, ms: Math.round(performance.now() - started) };
}

async function source(method, url, headers = {}, body = null) {
  const result = await api("/v1/sources/batcave/fetch", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ method, url, headers, body }),
  });
  if (result.status !== 200) {
    return { ...result, ok: false, error: result.data.error ?? `HTTP ${result.status}` };
  }
  return { ...result, ok: true, page: result.data };
}

try {
  const status = await api("/v1/status");
  const entry = (status.data.sources ?? []).find(({ id }) => id === "batcave");
  report("status", {
    http: status.status,
    batcave: entry?.enabled ?? false,
    solver: entry?.solverConfigured ?? false,
    sourceTransport: status.data.sourceTransport ?? "-",
  });
  if (!entry?.enabled) throw new Error("BatCave is not enabled: set GATEWAY_SOURCES=batcave");

  const before = (await api("/v1/metrics")).data.sources?.batcave ?? {};
  const homePage = await source("GET", `${BASE}/`);
  report("home (first request)", {
    gateway: homePage.ok ? 200 : homePage.error,
    site: homePage.page?.status ?? "-",
    title: homePage.page ? title(homePage.page.body) : "-",
    ms: homePage.ms,
    renewedHere: before.cookieAgeSeconds === null,
  });

  const search = await source("GET", `${BASE}/search/${encodeURIComponent(query)}`);
  const seriesPaths = [
    ...new Set(
      [
        ...(search.page?.body ?? "").matchAll(
          /href="(?:https:\/\/batcave\.biz)?(\/\d+-[^"/]+\.html)"/gu,
        ),
      ].map((match) => match[1]),
    ),
  ];
  report("search", {
    gateway: search.ok ? 200 : search.error,
    site: search.page?.status ?? "-",
    title: search.page ? title(search.page.body) : "-",
    series: seriesPaths.length,
    ms: search.ms,
  });

  let chapter;
  if (seriesPaths[0]) {
    const detail = await source("GET", `${BASE}${seriesPaths[0]}`);
    const data = /window\.__DATA__\s*=\s*(\{[\s\S]*?\});\s*<\/script>/u.exec(
      detail.page?.body ?? "",
    )?.[1];
    let parsed;
    try {
      parsed = data && JSON.parse(data);
    } catch {
      parsed = undefined;
    }
    chapter = parsed?.chapters?.[0] && { newsId: parsed.news_id, id: parsed.chapters[0].id };
    report("series page", {
      gateway: detail.ok ? 200 : detail.error,
      site: detail.page?.status ?? "-",
      title: detail.page ? title(detail.page.body) : "-",
      chapters: parsed?.chapters?.length ?? 0,
      ms: detail.ms,
    });
  }

  let firstImage;
  if (chapter) {
    const pages = await source(
      "POST",
      `${BASE}/engine/ajax/controller.php?mod=api&action=reader/getChapterData`,
      { "content-type": "application/json" },
      JSON.stringify({ news_id: String(chapter.newsId), chapter_id: String(chapter.id) }),
    );
    let images = [];
    try {
      images = JSON.parse(pages.page?.body ?? "{}").data?.images ?? [];
    } catch {
      images = [];
    }
    firstImage = images[0] && new URL(images[0].trim(), BASE).href;
    report("reader/getChapterData", {
      gateway: pages.ok ? 200 : pages.error,
      site: pages.page?.status ?? "-",
      images: images.length,
      imageHost: firstImage ? host(firstImage) : "-",
      ms: pages.ms,
    });
  }

  if (firstImage) {
    // Plain HTTPS from this server, no cookies: does the image host need the session?
    for (const [label, headers] of [
      ["image, no cookies", {}],
      ["image, no cookies + referer", { referer: `${BASE}/` }],
    ]) {
      const started = performance.now();
      try {
        const response = await fetch(firstImage, { headers, signal: AbortSignal.timeout(15_000) });
        await response.arrayBuffer();
        report(label, {
          http: response.status,
          type: response.headers.get("content-type") ?? "-",
          cfMitigated: response.headers.get("cf-mitigated") ?? "-",
          ms: Math.round(performance.now() - started),
        });
      } catch (error) {
        report(label, { error: error.name });
      }
    }
  }

  const after = (await api("/v1/metrics")).data.sources?.batcave ?? {};
  report("session metrics", {
    requests: after.requests,
    challenges: after.challenges,
    renewalsOk: after.renewalsOk,
    renewalsFailed: after.renewalsFailed,
    renewalAvgMs: after.renewalAvgMs,
    cookieAgeSeconds: after.cookieAgeSeconds,
  });

  // A separate renewal with the gateway's parameters, straight to FlareSolverr on the host:
  // its duration and the lifetime of each cookie (names only).
  const started = performance.now();
  try {
    const response = await fetch(solverUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        cmd: "request.get",
        url: `${BASE}/`,
        maxTimeout: 60_000,
        waitInSeconds: 5,
      }),
      signal: AbortSignal.timeout(90_000),
    });
    const data = await response.json();
    const solution = data.solution ?? {};
    report("forced renewal (solver)", {
      status: data.status,
      site: solution.status ?? "-",
      title: solution.response ? title(solution.response) : "-",
      cookies: (solution.cookies ?? []).length,
      ms: Math.round(performance.now() - started),
    });
    const now = Date.now() / 1_000;
    for (const cookie of solution.cookies ?? []) {
      report(`  cookie ${cookie.name}`.slice(0, 28), {
        domain: cookie.domain,
        lifetime:
          typeof cookie.expires === "number" && cookie.expires > 0
            ? `${Math.round((cookie.expires - now) / 60)} min`
            : "session",
        httpOnly: cookie.httpOnly ?? false,
      });
    }
  } catch (error) {
    report("forced renewal (solver)", { error: error.name });
  }
} catch (error) {
  console.error(`Smoke test stopped: ${error.message}`);
  process.exitCode = 1;
}
