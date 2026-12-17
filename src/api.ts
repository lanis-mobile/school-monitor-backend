import { Elysia, t } from "elysia";
import { Point } from "@influxdata/influxdb-client";
import influxWrite from "./influx";
import { getSchool } from "./handlers/schoollist";
import {
  getLatestVersions,
  getLoginVersionSummary,
  getReleaseNotes,
} from "./handlers/latestVersion";

const GitHubReleaseSummarySchema = t.Object({
  latestVersion: t.String(),
  isPreRelease: t.Boolean(),
  createdAt: t.String(),
  publishedAt: t.String(),
});

const GitHubReleaseSchema = t.Object({
  latestVersion: t.String(),
  isPreRelease: t.Boolean(),
  body: t.String(),
  createdAt: t.String(),
  publishedAt: t.String(),
});

const IzzyVersionSchema = t.Union([
  t.String(),
  t.Object({
    versionName: t.String(),
    versionCode: t.Number(),
  }),
]);

const AvailableVersionsSchema = t.Object({
  latestIOSVersion: t.String(),
  izzyOnDroidVersion: IzzyVersionSchema,
  playStoreVersion: t.String(),
  github: t.Nullable(GitHubReleaseSchema),
  timestamp: t.Date(),
});

const LoginVersionSummarySchema = t.Object({
  updateAvailable: t.Nullable(t.Boolean()),
  latestIOSVersion: t.String(),
  izzyOnDroidVersion: IzzyVersionSchema,
  playStoreVersion: t.String(),
  github: t.Nullable(GitHubReleaseSummarySchema),
  timestamp: t.Date(),
});

const ReleaseNotesResponseSchema = t.Object({
  latestVersion: t.String(),
  isPreRelease: t.Boolean(),
  body: t.String(),
  createdAt: t.String(),
  publishedAt: t.String(),
  timestamp: t.Date(),
});

const ErrorResponseSchema = t.Object({
  error: t.String(),
});

export const api = new Elysia({ prefix: "/api" })
  .post(
    "/log-login",
    async ({ query, headers, set }) => {
      const schoolID = query.schoolid;
      const versionCode = query.versioncode;
      const versionName = query.versionname;
      const platform = query.platform || "unknown";

      if (headers["user-agent"] !== "Lanis-Mobile" || !schoolID || !versionCode) {
        set.status = 200;
        return getLoginVersionSummary(platform, versionCode, versionName);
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

      set.status = 201;
      return getLoginVersionSummary(platform, versionCode, versionName);
    },
    {
      query: t.Object({
        schoolid: t.Optional(t.String()),
        versioncode: t.Optional(t.String()),
        versionname: t.Optional(t.String()),
        platform: t.Optional(t.String()),
      }),
      response: {
        200: LoginVersionSummarySchema,
        201: LoginVersionSummarySchema,
      },
      detail: {
        summary: "Log a client login and check for store updates",
        tags: ["Telemetry"],
      },
    },
  )
  .get(
    "/versions",
    async () => getLatestVersions(),
    {
      response: AvailableVersionsSchema,
      detail: {
        summary: "Get latest versions across all distribution channels",
        tags: ["Versions"],
      },
    },
  )
  .get(
    "/release-notes",
    async ({ query, status }) => {
      if (query.version) {
        const result = await getReleaseNotes(query.version);
        if (result.status === "invalid") {
          return status(400, { error: "Invalid version format" });
        }
        if (result.status === "not_found") {
          return status(404, { error: "Release notes not found" });
        }
        if (result.status === "error") {
          return status(503, { error: "Release notes unavailable" });
        }
        return { ...result.release, timestamp: result.cachedAt };
      }

      const data = await getLatestVersions();
      if (!data.github) {
        return status(503, { error: "Release notes unavailable" });
      }
      return { ...data.github, timestamp: data.timestamp };
    },
    {
      query: t.Object({
        version: t.Optional(t.String()),
      }),
      response: {
        200: ReleaseNotesResponseSchema,
        400: ErrorResponseSchema,
        404: ErrorResponseSchema,
        503: ErrorResponseSchema,
      },
      detail: {
        summary: "Get GitHub release notes (latest or by ?version=...)",
        tags: ["Versions"],
      },
    },
  )
  .get(
    "/release-notes/:version",
    async ({ params, status }) => {
      const result = await getReleaseNotes(params.version);
      if (result.status === "invalid") {
        return status(400, { error: "Invalid version format" });
      }
      if (result.status === "not_found") {
        return status(404, { error: "Release notes not found" });
      }
      if (result.status === "error") {
        return status(503, { error: "Release notes unavailable" });
      }
      return { ...result.release, timestamp: result.cachedAt };
    },
    {
      params: t.Object({
        version: t.String({ minLength: 1, maxLength: 64 }),
      }),
      response: {
        200: ReleaseNotesResponseSchema,
        400: ErrorResponseSchema,
        404: ErrorResponseSchema,
        503: ErrorResponseSchema,
      },
      detail: {
        summary: "Get GitHub release notes for a specific version tag (cached 6h)",
        tags: ["Versions"],
      },
    },
  )
  .get(
    "/ping",
    () => "pong",
    {
      response: t.String(),
      detail: {
        summary: "Health check",
        tags: ["System"],
      },
    },
  );
