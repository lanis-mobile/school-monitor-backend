import { GoogleAuth } from "google-auth-library";
import { config } from "../config";

const APP_ID = "io.github.alessioc42.sph";
const CACHE_TTL_MS = 1000 * 60 * 10;
const RETRY_TTL_MS = 1000 * 60;
const FETCH_TIMEOUT_MS = 10_000;
const ANDROID_PUBLISHER_SCOPE =
  "https://www.googleapis.com/auth/androidpublisher";
const ANDROID_PUBLISHER_BASE = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${APP_ID}`;

export type availableVersionsResponse = {
  latestIOSVersion: string;
  izzyOnDroidVersion:
    | string
    | {
        versionName: string;
        versionCode: number;
      };
  playStoreVersion: string;
  github: {
    latestVersion: string;
    isPreRelease: boolean;
    body: string;
    createdAt: string;
    publishedAt: string;
  } | null;
  timestamp: Date;
};

let lastAvailableVersion: availableVersionsResponse = {
  latestIOSVersion: "unknown",
  izzyOnDroidVersion: "unknown",
  playStoreVersion: "unknown",
  github: null,
  timestamp: new Date(),
};

let lastAttemptAt = 0;
let lastAttemptSucceeded = false;
let inFlightRefresh: Promise<void> | null = null;
let cachedGoogleAuth: GoogleAuth | null | undefined;

function parseServiceAccountCredentials(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    return JSON.parse(trimmed);
  }
  const decoded = Buffer.from(trimmed, "base64").toString("utf8");
  return JSON.parse(decoded);
}

function getGoogleAuth(): GoogleAuth | null {
  if (cachedGoogleAuth !== undefined) {
    return cachedGoogleAuth;
  }

  if (config.googlePlay.serviceAccountJson) {
    try {
      const credentials = parseServiceAccountCredentials(
        config.googlePlay.serviceAccountJson,
      );
      cachedGoogleAuth = new GoogleAuth({
        credentials,
        scopes: [ANDROID_PUBLISHER_SCOPE],
      });
      return cachedGoogleAuth;
    } catch (err) {
      console.error(
        "Failed to parse GOOGLE_PLAY_SERVICE_ACCOUNT_JSON:",
        err instanceof Error ? err.message : err,
      );
      cachedGoogleAuth = null;
      return null;
    }
  }

  if (config.googlePlay.credentialsPath) {
    cachedGoogleAuth = new GoogleAuth({
      keyFile: config.googlePlay.credentialsPath,
      scopes: [ANDROID_PUBLISHER_SCOPE],
    });
    return cachedGoogleAuth;
  }

  cachedGoogleAuth = null;
  return null;
}

// Cache the latest version for 10 minutes (retry after 1 minute if all sources failed)
export async function getLatestVersions(): Promise<availableVersionsResponse> {
  const ttl = lastAttemptSucceeded ? CACHE_TTL_MS : RETRY_TTL_MS;
  const refreshRequired =
    lastAttemptAt === 0 || Date.now() - lastAttemptAt > ttl;

  if (refreshRequired && !inFlightRefresh) {
    inFlightRefresh = refreshLatestVersions()
      .catch((err) => {
        console.error("Unexpected error refreshing latest versions:", err);
      })
      .finally(() => {
        inFlightRefresh = null;
      });
  }

  return lastAvailableVersion;
}

async function refreshLatestVersions(): Promise<void> {
  lastAttemptAt = Date.now();

  const [iosResult, izzyResult, playStoreResult, githubResult] =
    await Promise.allSettled([
      fetchIOSVersion(),
      fetchIzzyOnDroidVersion(),
      fetchPlayStoreVersion(),
      fetchGitHubRelease(),
    ]);

  const next: availableVersionsResponse = { ...lastAvailableVersion };
  let updated = false;

  if (iosResult.status === "fulfilled") {
    next.latestIOSVersion = iosResult.value;
    updated = true;
  } else {
    console.warn(
      "Failed to fetch iOS version:",
      formatError(iosResult.reason),
    );
  }

  if (izzyResult.status === "fulfilled") {
    next.izzyOnDroidVersion = izzyResult.value;
    updated = true;
  } else {
    console.warn(
      "Failed to fetch IzzyOnDroid version:",
      formatError(izzyResult.reason),
    );
  }

  if (playStoreResult.status === "fulfilled") {
    if (playStoreResult.value !== null) {
      next.playStoreVersion = playStoreResult.value;
      updated = true;
    }
  } else {
    console.warn(
      "Failed to fetch Play Store version:",
      formatError(playStoreResult.reason),
    );
  }

  if (githubResult.status === "fulfilled") {
    next.github = githubResult.value;
    updated = true;
  } else {
    console.warn(
      "Failed to fetch GitHub release:",
      formatError(githubResult.reason),
    );
  }

  lastAttemptSucceeded = updated;
  if (updated) {
    next.timestamp = new Date();
  }
  lastAvailableVersion = next;
}

function formatError(err: unknown): string {
  if (err instanceof Error) {
    const cause =
      "cause" in err && err.cause instanceof Error
        ? ` (${err.cause.message})`
        : "";
    return `${err.message}${cause}`;
  }
  return String(err);
}

async function fetchIOSVersion(): Promise<string> {
  // Search does not work with APP_ID on iTunes for some reason
  const response = await fetch(
    "https://itunes.apple.com/search?term=Lanis-Mobile&entity=software&country=de&limit=1",
    { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) },
  );
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${response.statusText}`);
  }
  const json = (await response.json()) as {
    results?: Array<{ version?: string }>;
  };
  const version = json.results?.[0]?.version?.replace("v", "");
  if (!version) {
    throw new Error("No version found in iTunes response");
  }
  return version;
}

async function fetchIzzyOnDroidVersion(): Promise<
  availableVersionsResponse["izzyOnDroidVersion"]
> {
  const response = await fetch(
    `https://apt.izzysoft.de/fdroid/api/v1/packages/${APP_ID}`,
    { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) },
  );
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${response.statusText}`);
  }
  const json = (await response.json()) as {
    packages?: Array<{ versionName: string; versionCode: number }>;
    suggestedVersionCode?: number;
  };
  const version =
    json.packages?.[0] ??
    (json.suggestedVersionCode !== undefined
      ? String(json.suggestedVersionCode)
      : undefined);
  if (!version) {
    throw new Error("No version found in IzzyOnDroid response");
  }
  return version;
}

type PlayTrackRelease = {
  name?: string;
  status?: string;
  versionCodes?: string[];
};

async function fetchPlayStoreVersion(): Promise<string | null> {
  const auth = getGoogleAuth();
  if (!auth) {
    return null;
  }

  const client = await auth.getClient();
  const { token } = await client.getAccessToken();
  if (!token) {
    throw new Error("Failed to obtain Google OAuth2 access token");
  }

  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };

  const editRes = await fetch(`${ANDROID_PUBLISHER_BASE}/edits`, {
    method: "POST",
    headers,
    body: "{}",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!editRes.ok) {
    throw new Error(`Edit insert failed: HTTP ${editRes.status}`);
  }
  const editJson = (await editRes.json()) as { id?: string };
  const editId = editJson.id;
  if (!editId) {
    throw new Error("Edit insert returned no edit ID");
  }

  const encodedEditId = encodeURIComponent(editId);
  try {
    const trackRes = await fetch(
      `${ANDROID_PUBLISHER_BASE}/edits/${encodedEditId}/tracks/production`,
      {
        headers,
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
    );
    if (!trackRes.ok) {
      throw new Error(`Track get failed: HTTP ${trackRes.status}`);
    }
    const trackJson = (await trackRes.json()) as {
      releases?: PlayTrackRelease[];
    };
    const releases = trackJson.releases ?? [];
    const activeRelease =
      releases.find((r) => r.status === "completed") ??
      releases.find((r) => r.status === "inProgress");

    const rawName = activeRelease?.name?.trim();
    const normalizedName = rawName?.match(/^\d+\s*\(([^)]+)\)$/)?.[1] ?? rawName;
    const version = normalizedName || activeRelease?.versionCodes?.[0];
    if (!version) {
      throw new Error("No active release version found on production track");
    }
    return version;
  } finally {
    await fetch(`${ANDROID_PUBLISHER_BASE}/edits/${encodedEditId}`, {
      method: "DELETE",
      headers,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    }).catch(() => {
      // Best-effort cleanup of temporary edit
    });
  }
}

async function fetchGitHubRelease(): Promise<
  NonNullable<availableVersionsResponse["github"]>
> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "school-monitor-backend",
  };
  if (config.github.token) {
    headers.Authorization = `Bearer ${config.github.token}`;
  }
  const response = await fetch(
    "https://api.github.com/repos/lanis-mobile/lanis/releases/latest",
    {
      headers,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    },
  );
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${response.statusText}`);
  }
  const json = (await response.json()) as {
    tag_name?: string;
    prerelease?: boolean;
    body?: string;
    created_at?: string;
    published_at?: string;
  };
  if (!json.tag_name) {
    throw new Error("No tag_name found in GitHub release response");
  }
  return {
    body: json.body ?? "",
    createdAt: json.created_at ?? "",
    latestVersion: json.tag_name,
    isPreRelease: Boolean(json.prerelease),
    publishedAt: json.published_at ?? "",
  };
}
