import { ErrorRequestHandler, Router } from "express";
import type { Request, Response, NextFunction } from "express";
import { Point } from "@influxdata/influxdb-client";
import influxWrite from "./influx";
import { getSchool } from "./handlers/schoollist";
import {
  getLatestVersions,
  getLoginVersionSummary,
  getReleaseNotes,
} from "./handlers/latestVersion";

const api = Router();

const r = (
  fn: (req: Request, res: Response, next: NextFunction) => Promise<any>,
) => {
  return (req: Request, res: Response, next: NextFunction) => {
    return Promise.resolve(fn(req, res, next)).catch(next);
  };
};

api.post(
  "/log-login",
  r(async (req: Request, res: Response) => {
    const schoolID = req.query.schoolid as string;
    const versionCode = req.query.versioncode as string;
    const versionName = req.query.versionname as string | undefined;
    const platform = (req.query.platform as string) || "unknown";
    if (
      req.headers["user-agent"] !== "Lanis-Mobile" ||
      !schoolID ||
      !versionCode
    ) {
      res
        .status(200)
        .json(await getLoginVersionSummary(platform, versionCode, versionName));
      return;
    }
    const school = await getSchool(schoolID);
    const dataPoint = new Point("clientloginmesurement");
    dataPoint.tag(
      "school",
      `${schoolID} ${school?.name ?? ""}`.trimEnd() || "unknown",
    );
    dataPoint.tag("school_id", schoolID || "unknown");
    dataPoint.tag("school_bezirk_id", school?.bezirk_id || "unknown");
    dataPoint.tag("version_code", versionCode || "unknown");
    dataPoint.tag("platform", platform || "unknown");
    dataPoint.stringField("school_name", school?.name || "unknown");
    dataPoint.stringField("school_city", school?.city || "unknown");
    dataPoint.stringField("school_bezirk", school?.bezirk || "unknown");

    influxWrite.writePoint(dataPoint);

    res
      .status(201)
      .json(await getLoginVersionSummary(platform, versionCode, versionName));
  }),
);

api.get(
  "/versions",
  r(async (_req, res) => {
    const data = await getLatestVersions();
    return res.json(data);
  }),
);

api.get(
  "/release-notes",
  r(async (req, res) => {
    const version = req.query.version as string | undefined;
    if (version) {
      const result = await getReleaseNotes(version);
      if (result.status === "invalid") {
        return res.status(400).json({ error: "Invalid version format" });
      }
      if (result.status === "not_found") {
        return res.status(404).json({ error: "Release notes not found" });
      }
      if (result.status === "error") {
        return res.status(503).json({ error: "Release notes unavailable" });
      }
      return res.json({
        ...result.release,
        timestamp: result.cachedAt,
      });
    }

    const data = await getLatestVersions();
    if (!data.github) {
      return res.status(503).json({ error: "Release notes unavailable" });
    }
    return res.json({
      ...data.github,
      timestamp: data.timestamp,
    });
  }),
);

api.get(
  "/release-notes/:version",
  r(async (req, res) => {
    const version = req.params.version as string;
    const result = await getReleaseNotes(version);
    if (result.status === "invalid") {
      return res.status(400).json({ error: "Invalid version format" });
    }
    if (result.status === "not_found") {
      return res.status(404).json({ error: "Release notes not found" });
    }
    if (result.status === "error") {
      return res.status(503).json({ error: "Release notes unavailable" });
    }
    return res.json({
      ...result.release,
      timestamp: result.cachedAt,
    });
  }),
);

api.get(
  "/ping",
  r(async (_req: Request, res: Response) => {
    res.send("pong");
  }),
);

api.use(
  (
    err: ErrorRequestHandler,
    req: Request,
    res: Response,
    _next: NextFunction,
  ) => {
    console.error(err);
    res.status(500);
    res.end();
  },
);

export default api;
