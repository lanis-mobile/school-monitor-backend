import { checkConfig } from "./config";
checkConfig();

import express from "express";
import { Request, Response } from "express";
import api from "./api";
import influxWrite, { influxInterval } from "./influx";
import { getLatestVersions } from "./handlers/latestVersion";
const app = express();

app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use("/api", api);

app.get("*splat", (_req: Request, res: Response) => {
  res.redirect("https://lanis-mobile.github.io");
});

const server = app.listen(3000, () => {
  console.log("Application started on port 3000!");
  void getLatestVersions();
});

let shuttingDown = false;
function shutdown(signal: NodeJS.Signals) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`got ${signal}, exiting server...`);
  clearInterval(influxInterval);
  server.close();
  server.closeAllConnections();
  void influxWrite
    .close()
    .catch((err) => {
      console.error("Error closing InfluxDB write API:", err);
    })
    .finally(() => {
      process.exit(0);
    });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
