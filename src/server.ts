import { checkConfig } from "./config";
checkConfig();

import { Elysia } from "elysia";
import { openapi } from "@elysiajs/openapi";
import { api } from "./api";
import influxWrite, { influxInterval } from "./influx";
import { getLatestVersions } from "./handlers/latestVersion";

const app = new Elysia()
  .use(
    openapi({
      provider: "swagger-ui",
      path: "/api/docs",
      specPath: "/api/docs/json",
      // @elysiajs/openapi strips the leading "/" from specPath, which breaks
      // relative resolution under nested paths like /api/docs; override at runtime.
      swagger: { url: "/api/docs/json" } as never,
      documentation: {
        info: {
          title: "Lanis School Monitor Backend",
          version: "2.0.1",
          description:
            "Login telemetry, store version checks, and GitHub release notes API for Lanis-Mobile.",
        },
      },
    }),
  )
  .use(api)
  .get("/*", ({ redirect }) => redirect("https://lanis-mobile.github.io", 302), {
    detail: { hide: true },
  })
  .listen(3000, () => {
    console.log("Application started on port 3000!");
    void getLatestVersions();
  });

let shuttingDown = false;
function shutdown(signal: NodeJS.Signals) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`got ${signal}, exiting server...`);
  clearInterval(influxInterval);
  void (async () => {
    try {
      await app.stop();
    } catch (err) {
      console.error("Error stopping HTTP server:", err);
    }
    try {
      await influxWrite.close();
    } catch (err) {
      console.error("Error closing InfluxDB write API:", err);
    }
    process.exit(0);
  })();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
