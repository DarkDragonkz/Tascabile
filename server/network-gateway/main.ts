import { readConfig } from "./config.ts";
import { createGateway } from "./server.ts";

function log(event: Record<string, string | number>): void {
  process.stdout.write(`${JSON.stringify(event)}\n`);
}

try {
  const config = readConfig();
  const controller = new AbortController();
  const server = createGateway(config, { logger: log, signal: controller.signal });
  const stop = () => {
    if (controller.signal.aborted) return;
    controller.abort();
    server.close(() => log({ event: "stopped" }));
    setTimeout(() => server.closeAllConnections(), 5_000).unref();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  server.once("error", () => {
    log({ event: "startup_failed", reason: "listen" });
    process.exitCode = 1;
  });
  server.listen(config.port, config.host, () => log({ event: "listening" }));
} catch (error) {
  log({
    event: "startup_failed",
    reason: error instanceof Error ? error.message : "configuration",
  });
  process.exitCode = 1;
}
