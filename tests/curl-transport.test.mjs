// curl transport of the source sessions, run against tests/helpers/fake-curl.mjs (no network).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { test } from "node:test";

import {
  configString,
  createCurlTransport,
  curlArgs,
  curlConfig,
  curlVersion,
} from "../server/network-gateway/curl-transport.ts";

const FAKE = [resolve("tests/helpers/fake-curl.mjs")];
const COOKIE = "__guard_trust=secret-cookie-value; PHPSESSID=sess-secret";
const UA = "Mozilla/5.0 (X11; Linux x86_64) Chrome/152.0.0.0 Safari/537.36";

function transport({ addresses = ["93.184.216.34"], spawned = [] } = {}) {
  return createCurlTransport({
    command: process.execPath,
    prefixArgs: FAKE,
    resolve: async () => addresses,
    onSpawn: (child) => spawned.push(child),
  });
}

function init(overrides = {}) {
  return {
    method: "GET",
    headers: { "user-agent": UA, cookie: COOKIE, accept: "text/html" },
    body: null,
    maxBytes: 4 * 1024 * 1024,
    signal: AbortSignal.timeout(10_000),
    timeoutMs: 10_000,
    ...overrides,
  };
}

const url = (path) => new URL(`https://batcave.biz${path}`);

test("curl: fixed arguments, pinned address, and secrets only on stdin", async () => {
  const body = 'news_id="1"\\\n{"chapter_id":"2"}';
  const response = await transport()(
    url("/engine/ajax/controller.php?mod=api&action=reader/getChapterData"),
    init({
      method: "POST",
      headers: {
        "user-agent": UA,
        cookie: COOKIE,
        "content-type": "application/json",
        "accept-encoding": "identity",
      },
      body,
    }),
  );
  assert.equal(response.status, 200);
  assert.equal(response.httpVersion, "2");
  const { args, config, headers } = JSON.parse(response.body.toString("utf8"));
  assert.equal(args[0], "--disable");
  assert.deepEqual(args.slice(1, 3), ["--config", "-"]);
  const pair = (flag) => args[args.indexOf(flag) + 1];
  assert.equal(pair("--resolve"), "batcave.biz:443:93.184.216.34");
  assert.equal(pair("--proto"), "=https");
  assert.equal(pair("--noproxy"), "*");
  assert.equal(pair("--max-filesize"), String(4 * 1024 * 1024));
  assert.equal(pair("--max-time"), "10.0");
  for (const flag of [
    "--http2",
    "--tlsv1.2",
    "--compressed",
    "--no-netrc",
    "--include",
    "--globoff",
  ]) {
    assert.ok(args.includes(flag), flag);
  }
  for (const flag of ["-L", "--location", "--cookie-jar", "-c", "--insecure", "-k"]) {
    assert.ok(!args.includes(flag), flag);
  }
  const argv = args.join(" ");
  assert.doesNotMatch(argv, /secret|Mozilla|chapter_id|batcave\.biz\/engine/u);

  assert.equal(
    config.url,
    "https://batcave.biz/engine/ajax/controller.php?mod=api&action=reader/getChapterData",
  );
  assert.equal(config.request, "POST");
  assert.equal(config["data-raw"], body);
  assert.deepEqual(headers, [
    `user-agent: ${UA}`,
    `cookie: ${COOKIE}`,
    "content-type: application/json",
  ]);
});

test("curl: response headers, repeated Set-Cookie and 1xx blocks are parsed", async () => {
  const response = await transport()(url("/"), init());
  assert.deepEqual(response.headers["set-cookie"], ["a=1; Path=/", "b=2; HttpOnly"]);
  assert.equal(response.headers["content-type"], "application/json");
  assert.equal(response.headers["x-one"], "1, 2");
  const continued = await transport()(url("/continue"), init());
  assert.equal(continued.status, 200);
  assert.equal(continued.httpVersion, "1.1");
  assert.equal(continued.body.toString(), "after continue");
});

test("curl: redirects are returned to the caller, not followed", async () => {
  const response = await transport()(url("/redirect"), init());
  assert.equal(response.status, 302);
  assert.equal(response.headers.location, "/next");
});

test("curl: IPv6 addresses are bracketed in --resolve", async () => {
  const response = await transport({ addresses: ["2606:4700::6810:84e5"] })(url("/"), init());
  const { args } = JSON.parse(response.body.toString("utf8"));
  assert.equal(args[args.indexOf("--resolve") + 1], "batcave.biz:443:[2606:4700::6810:84e5]");
});

test("curl: private or special addresses are refused before curl starts", async () => {
  for (const address of ["10.0.0.8", "127.0.0.1", "169.254.169.254", "::1", "fd00::1"]) {
    const spawned = [];
    await assert.rejects(transport({ addresses: [address], spawned })(url("/"), init()), {
      code: "ACCESS_DENIED",
    });
    assert.equal(spawned.length, 0, address);
  }
  await assert.rejects(transport()(new URL("https://batcave.biz:8443/"), init()), {
    code: "ACCESS_DENIED",
  });
});

test("curl: header values with line breaks are refused (no header injection)", async () => {
  const spawned = [];
  await assert.rejects(
    transport({ spawned })(url("/"), init({ headers: { "x-test": "a\r\nx-evil: 1" } })),
    { code: "INVALID_REQUEST" },
  );
  assert.equal(spawned.length, 0);
  assert.equal(configString('a"b\\c\nd'), '"a\\"b\\\\c\\nd"');
});

test("curl: exit codes map to gateway errors", async () => {
  for (const [code, expected, retryable] of [
    [6, "UPSTREAM_UNAVAILABLE", true],
    [7, "UPSTREAM_UNAVAILABLE", true],
    [28, "UPSTREAM_TIMEOUT", false],
    [35, "UPSTREAM_UNAVAILABLE", false],
    [58, "UPSTREAM_UNAVAILABLE", false],
    [59, "UPSTREAM_UNAVAILABLE", false],
    [60, "UPSTREAM_UNAVAILABLE", false],
    [63, "UPSTREAM_TOO_LARGE", false],
    [1, "UPSTREAM_UNAVAILABLE", false],
  ]) {
    await assert.rejects(transport()(url(`/exit/${code}`), init()), (error) => {
      assert.equal(error.code, expected, String(code));
      assert.equal(error.retryable, retryable, String(code));
      return true;
    });
  }
});

async function exited(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await once(child, "exit");
}

test("curl: abort and byte limit kill the process, leaving none behind", async () => {
  const spawned = [];
  const controller = new AbortController();
  const pending = transport({ spawned })(url("/hang"), init({ signal: controller.signal }));
  await new Promise((resolve) => setTimeout(resolve, 200));
  controller.abort();
  await assert.rejects(pending, { code: "UPSTREAM_TIMEOUT" });
  await exited(spawned[0]);
  assert.ok(spawned[0].exitCode !== null || spawned[0].signalCode !== null);

  await assert.rejects(transport({ spawned })(url("/big"), init({ maxBytes: 1_000 })), {
    code: "UPSTREAM_TOO_LARGE",
  });
  await exited(spawned[1]);

  await assert.rejects(transport({ spawned })(url("/"), init({ signal: AbortSignal.abort() })), {
    code: "UPSTREAM_TIMEOUT",
  });
  assert.equal(spawned.length, 2);
});

test("curl: version string for /v1/status, and a missing curl is reported", async () => {
  assert.equal(
    await curlVersion({ command: process.execPath, prefixArgs: FAKE }),
    "curl 8.14.1 OpenSSL/3.5.9",
  );
  await assert.rejects(
    curlVersion({ command: resolve("tests/helpers/missing-curl") }),
    /curl unavailable/u,
  );
});

// The fake curl cannot show how curl reads a URL: these run the installed one. Every
// connection goes to a loopback listener (--connect-to), never to the source.
const realCurl = spawnSync("curl", ["--version"]).status === 0;

for (const path of ["/ComicList/y[from]=2020/y[to]=2024/", "/search/[1-3]"]) {
  test(
    `real curl: ${path} is one literal request, not a range`,
    { skip: !realCurl && "curl is not installed" },
    async (t) => {
      let connections = 0;
      const server = createServer((socket) => {
        connections++;
        socket.on("error", () => {});
        socket.destroy();
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      t.after(() => server.close());
      const args = curlArgs(url(path), "127.0.0.1", init())
        // Windows builds of curl may lack HTTP/2; it does not change URL parsing.
        .filter((argument) => argument !== "--http2");
      const child = spawn("curl", [
        ...args,
        "--connect-to",
        `::127.0.0.1:${server.address().port}`,
      ]);
      child.stdin.end(curlConfig(url(path), init()));
      const [code] = await once(child, "close");
      // 3 is "URL malformed" (bad range); here the listener just drops the TLS handshake.
      assert.notEqual(code, 3);
      assert.equal(connections, 1);
    },
  );
}
