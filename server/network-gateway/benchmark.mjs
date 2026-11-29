import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, rmdir } from "node:fs/promises";
import { createServer, request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readConfig } from "./config.ts";
import { createGateway } from "./server.ts";

const HOST = "127.0.0.1";
const FIXTURE_HOSTNAME = "catalog.example.com";
const PINNED_IP = "93.184.216.34";
const TOKEN = randomBytes(32).toString("hex");
const TIMEOUT_MS = 250;
const FIXTURE_DELAY_MS = 650;
const CATALOG = "/v1/juinjutsu/catalog?page=";
const config = readConfig({
  GATEWAY_TOKEN: TOKEN,
  GATEWAY_CATALOG_URL: `https://${FIXTURE_HOSTNAME}/catalog/{page}`,
  GATEWAY_TIMEOUT_MS: String(TIMEOUT_MS),
});
const payload = JSON.stringify({
  comics: Array.from({ length: 30 }, (_, index) => ({
    id: index + 1,
    name: `Fixture Title ${index + 1}`,
    stub: `fixture-title-${index + 1}`,
  })),
});

async function makeCertificate() {
  const directory = await mkdtemp(join(tmpdir(), "tascabile-benchmark-"));
  const certPath = join(directory, "cert.pem");
  const keyPath = join(directory, "key.pem");
  try {
    const result = spawnSync(
      process.env.TASCABILE_BENCH_OPENSSL ?? "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-subj",
        `/CN=${FIXTURE_HOSTNAME}`,
        "-addext",
        `subjectAltName=DNS:${FIXTURE_HOSTNAME}`,
        "-keyout",
        keyPath,
        "-out",
        certPath,
      ],
      { stdio: "ignore", timeout: 15_000, windowsHide: true },
    );
    if (result.status !== 0) {
      throw new Error("OpenSSL unavailable. Set TASCABILE_BENCH_OPENSSL to its executable path.");
    }
    const [cert, key] = await Promise.all([readFile(certPath), readFile(keyPath)]);
    return { cert, key };
  } finally {
    await Promise.all([rm(keyPath, { force: true }), rm(certPath, { force: true })]);
    await rmdir(directory);
  }
}

async function startLocal(server, run) {
  server.listen(0, HOST);
  await once(server, "listening");
  try {
    return await run(server.address().port);
  } finally {
    const closed = once(server, "close");
    server.close();
    await closed;
  }
}

const certificate = await makeCertificate();
let upstreamCalls = 0;
const upstream = createServer(certificate, (incoming, response) => {
  upstreamCalls++;
  const send = () => response.writeHead(200, { "content-type": "application/json" }).end(payload);
  if (incoming.url.endsWith("/20")) {
    const timer = setTimeout(send, FIXTURE_DELAY_MS);
    response.once("close", () => clearTimeout(timer));
  } else {
    send();
  }
});

async function callGateway(port, page) {
  const response = await fetch(`http://${HOST}:${port}${CATALOG}${page}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
    signal: AbortSignal.timeout(2_000),
  });
  return { status: response.status, bytes: (await response.arrayBuffer()).byteLength };
}

await startLocal(upstream, async (upstreamPort) => {
  const localTransport = {
    port: upstreamPort,
    ca: certificate.cert,
    lookup: (_hostname, _options, callback) => callback(null, HOST, 4),
  };
  const withGateway = (run) =>
    startLocal(
      createGateway(config, {
        resolve: async () => [PINNED_IP],
        request: (url, options, callback) => {
          assert.equal(url.hostname, FIXTURE_HOSTNAME);
          assert.equal(options.rejectUnauthorized, true);
          options.lookup(url.hostname, {}, (error, address, family) => {
            assert.ifError(error);
            assert.equal(address, PINNED_IP);
            assert.equal(family, 4);
          });
          // Only the benchmark transport redirects the approved socket to the local HTTPS fixture.
          return request(url, { ...options, ...localTransport }, callback);
        },
      }),
      run,
    );

  const direct = (page) =>
    new Promise((resolve, reject) => {
      const outgoing = request(
        new URL(`https://${FIXTURE_HOSTNAME}/catalog/${page}`),
        {
          ...localTransport,
          agent: false,
          family: 4,
          maxHeaderSize: 8 * 1024,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        },
        (response) => {
          let bytes = 0;
          response.on("data", (chunk) => {
            bytes += chunk.length;
          });
          response.once("end", () => resolve({ status: response.statusCode, bytes }));
          response.once("error", reject);
        },
      );
      outgoing.once("error", reject);
      outgoing.end();
    });

  const measure = async (name, expectedFailures, run) => {
    const times = [];
    const cpuStart = process.cpuUsage();
    const upstreamBefore = upstreamCalls;
    let failures = 0;
    let responseBytes = 0;
    const sample = async (call) => {
      const start = performance.now();
      try {
        const response = await call();
        responseBytes += response.bytes;
        failures += Number(response.status !== 200);
      } catch {
        failures++;
      } finally {
        times.push(performance.now() - start);
      }
    };
    await run(sample);
    const cpu = process.cpuUsage(cpuStart);
    const n = times.length;
    const middle = Math.floor(n / 2);
    const round = (value) => Number(value.toFixed(2));
    times.sort((left, right) => left - right);
    console.log(
      JSON.stringify({
        name,
        n,
        meanMs: round(times.reduce((sum, value) => sum + value, 0) / n),
        medianMs: round(n % 2 ? times[middle] : (times[middle - 1] + times[middle]) / 2),
        p95Ms: n >= 30 ? round(times[Math.ceil(n * 0.95) - 1]) : undefined,
        failures,
        successPercent: round((1 - failures / n) * 100),
        upstreamCalls: upstreamCalls - upstreamBefore,
        responseBytes,
        cpuMs: (cpu.user + cpu.system) / 1_000,
        rssMiB: round(process.memoryUsage.rss() / 1024 / 1024),
      }),
    );
    assert.equal(failures, expectedFailures, `${name}: unexpected successful or failed calls`);
  };

  for (let i = 0; i < 3; i++) await direct(1);
  await withGateway(async (port) => {
    for (let i = 0; i < 3; i++) await callGateway(port, 1);
  });
  await measure("direct HTTPS", 0, async (sample) => {
    for (let i = 0; i < 40; i++) await sample(() => direct(1));
  });
  await measure("gateway cold", 0, async (sample) => {
    for (let batch = 0; batch < 4; batch++) {
      await withGateway(async (port) => {
        for (let page = 1; page <= 10; page++) await sample(() => callGateway(port, page));
      });
    }
  });
  await measure("gateway warm", 0, async (sample) => {
    for (let batch = 0; batch < 4; batch++) {
      await withGateway(async (port) => {
        assert.equal((await callGateway(port, 1)).status, 200);
        for (let i = 0; i < 10; i++) await sample(() => callGateway(port, 1));
      });
    }
  });
  await measure("direct 10 concurrent", 0, async (sample) => {
    for (let batch = 0; batch < 4; batch++) {
      await Promise.all(Array.from({ length: 10 }, () => sample(() => direct(1))));
    }
  });
  await measure("gateway 10 concurrent same cold key", 0, async (sample) => {
    for (let batch = 0; batch < 4; batch++) {
      await withGateway((port) =>
        Promise.all(Array.from({ length: 10 }, () => sample(() => callGateway(port, 1)))),
      );
    }
  });
  await measure("direct timeout", 5, async (sample) => {
    for (let i = 0; i < 5; i++) await sample(() => direct(20));
  });
  await measure("gateway timeout", 5, (sample) =>
    withGateway(async (port) => {
      for (let i = 0; i < 5; i++) await sample(() => callGateway(port, 20));
    }),
  );
  const offlinePort = await withGateway((port) => port);
  await measure("gateway offline", 10, async (sample) => {
    for (let i = 0; i < 10; i++) await sample(() => callGateway(offlinePort, 1));
  });
});
