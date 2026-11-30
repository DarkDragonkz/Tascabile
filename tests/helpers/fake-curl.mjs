// Stand-in for curl in tests/curl-transport.test.mjs: reads the config from stdin like
// `curl --config -`, then answers according to the URL path. Never touches the network.
const args = process.argv.slice(2);

if (args.includes("--version")) {
  process.stdout.write(
    "curl 8.14.1 (x86_64-pc-linux-gnu) libcurl/8.14.1 OpenSSL/3.5.9 zlib/1.3.1 brotli/1.1.0 nghttp2/1.64.0\n" +
      "Release-Date: 2025-06-04\nProtocols: https\n",
  );
  process.exit(0);
}

function unquote(value) {
  const inner = value.slice(1, -1);
  return inner.replace(/\\(.)/gu, (_, char) => ({ t: "\t", n: "\n", r: "\r" })[char] ?? char);
}

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  input += chunk;
});
process.stdin.on("end", () => {
  const config = {};
  const headers = [];
  for (const line of input.split("\n").filter(Boolean)) {
    const match = /^([\w-]+) = (".*")$/u.exec(line);
    if (!match) {
      process.stderr.write("bad config line\n");
      process.exit(2);
    }
    if (match[1] === "header") headers.push(unquote(match[2]));
    else config[match[1]] = unquote(match[2]);
  }
  const path = new URL(config.url).pathname;
  const out = (text) => process.stdout.write(text);

  const exit = /^\/exit\/(\d+)$/u.exec(path);
  if (exit) {
    process.stderr.write(`curl: (${exit[1]}) failure for ${config.url}\n`);
    process.exit(Number(exit[1]));
  }
  if (path === "/hang") {
    setInterval(() => {}, 1_000);
    return;
  }
  if (path === "/big") {
    out("HTTP/2 200\r\ncontent-type: text/html\r\n\r\n");
    out("x".repeat(256 * 1024));
    return;
  }
  if (path === "/continue") {
    out(
      "HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\ncontent-type: text/html\r\n\r\nafter continue",
    );
    return;
  }
  if (path === "/redirect") {
    out("HTTP/2 302\r\nlocation: /next\r\ncontent-length: 0\r\n\r\n");
    return;
  }
  out(
    "HTTP/2 200\r\ncontent-type: application/json\r\nset-cookie: a=1; Path=/\r\nset-cookie: b=2; HttpOnly\r\n" +
      "x-one: 1\r\nx-one: 2\r\n\r\n",
  );
  out(JSON.stringify({ args, config, headers }));
});
