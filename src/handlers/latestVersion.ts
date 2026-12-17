import { GoogleAuth } from "google-auth-library";
import { config } from "../config";

const APP_ID = "io.github.alessioc42.sph";
const CACHE_TTL_MS = 1000 * 60 * 10;
const RETRY_TTL_MS = 1000 * 60;
const RELEASE_NOTES_TTL_MS = 1000 * 60 * 60 * 6;
const RELEASE_NOTES_NOT_FOUND_TTL_MS = 1000 * 60 * 10;
const MAX_RELEASE_NOTES_CACHE = 100;
const MAX_RELEASE_NOTES_NOT_FOUND_CACHE = 200;
const MAX_CONCURRENT_RELEASE_NOTES_FETCHES = 5;
const FETCH_TIMEOUT_MS = 10_000;
const VERSION_TAG_RE = /^[a-zA-Z0-9._+-]{1,64}$/;
const ANDROID_PUBLISHER_SCOPE =
  "https://www.googleapis.com/auth/androidpublisher";
const ANDROID_PUBLISHER_BASE = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${APP_ID}`;

export type GitHubRelease = {
  latestVersion: string;
  isPreRelease: boolean;
  body: string;
  createdAt: string;
  publishedAt: string;
};

export type availableVersionsResponse = {
  latestIOSVersion: string;
  izzyOnDroidVersion:
    | string
    | {
        versionName: string;
        versionCode: number;
      };
  playStoreVersion: string;
  github: GitHubRelease | null;
  timestamp: Date;
};

export type LoginVersionSummary = {
  updateAvailable: boolean | null;
  latestIOSVersion: string;
  izzyOnDroidVersion: availableVersionsResponse["izzyOnDroidVersion"];
  playStoreVersion: string;
  github: Omit<NonNullable<availableVersionsResponse["github"]>, "body"> | null;
  timestamp: Date;
};

let lastAvailableVersion: availableVersionsResponse = {
  latestIOSVersion: "unknown",
  izzyOnDroidVersion: "unknown",
  playStoreVersion: "unknown",
  github: null,
  timestamp: new Date(),
};

let lastPlayStoreVersionCode: number | null = null;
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

function compareSemver(a: string, b: string): number {
  const clean = (v: string) =>
    v
      .trim()
      .replace(/^v/i, "")
      .split("+")[0]
      .split("-")[0]
      .split(".")
      .map((n) => Number.parseInt(n, 10) || 0);
  const pa = clean(a);
  const pb = clean(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function parseGitHubTag(tag: string): {
  versionName: string;
  versionCode: number | null;
} {
  const stripped = tag.trim().replace(/^v/i, "");
  const [versionName, buildStr] = stripped.split("+");
  const parsedCode = buildStr ? Number.parseInt(buildStr, 10) : Number.NaN;
  return {
    versionName,
    versionCode: Number.isFinite(parsedCode) ? parsedCode : null,
  };
}

function isUpdateAvailable(
  versions: availableVersionsResponse,
  platform: string,
  versionCode?: string,
  versionName?: string,
): boolean | null {
  const clientCode = versionCode ? Number.parseInt(versionCode, 10) : Number.NaN;
  const hasClientCode = Number.isFinite(clientCode);
  const normalizedPlatform = platform.toLowerCase();

  if (normalizedPlatform === "android") {
    const storeCodes: number[] = [];
    if (lastPlayStoreVersionCode !== null) {
      storeCodes.push(lastPlayStoreVersionCode);
    }
    if (typeof versions.izzyOnDroidVersion === "object") {
      if (Number.isFinite(versions.izzyOnDroidVersion.versionCode)) {
        storeCodes.push(versions.izzyOnDroidVersion.versionCode);
      }
    } else if (versions.izzyOnDroidVersion !== "unknown") {
      const izzyCode = Number.parseInt(versions.izzyOnDroidVersion, 10);
      if (Number.isFinite(izzyCode)) {
        storeCodes.push(izzyCode);
      }
    }

    if (hasClientCode && storeCodes.length > 0) {
      return Math.max(...storeCodes) > clientCode;
    }
    if (versionName && versions.playStoreVersion !== "unknown") {
      return compareSemver(versions.playStoreVersion, versionName) > 0;
    }
    return null;
  }

  if (normalizedPlatform === "ios") {
    if (versions.latestIOSVersion === "unknown") {
      return null;
    }
    if (versionName) {
      return compareSemver(versions.latestIOSVersion, versionName) > 0;
    }
    if (hasClientCode && versions.github?.latestVersion) {
      const gh = parseGitHubTag(versions.github.latestVersion);
      if (
        gh.versionCode !== null &&
        compareSemver(versions.latestIOSVersion, gh.versionName) === 0
      ) {
        return gh.versionCode > clientCode;
      }
    }
    return null;
  }

  return null;
}

export async function getLoginVersionSummary(
  platform: string,
  versionCode?: string,
  versionName?: string,
): Promise<LoginVersionSummary> {
  const versions = await getLatestVersions();
  const github = versions.github
    ? {
        latestVersion: versions.github.latestVersion,
        isPreRelease: versions.github.isPreRelease,
        createdAt: versions.github.createdAt,
        publishedAt: versions.github.publishedAt,
      }
    : null;

  return {
    updateAvailable: isUpdateAvailable(
      versions,
      platform,
      versionCode,
      versionName,
    ),
    latestIOSVersion: versions.latestIOSVersion,
    izzyOnDroidVersion: versions.izzyOnDroidVersion,
    playStoreVersion: versions.playStoreVersion,
    github,
    timestamp: versions.timestamp,
  };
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
      next.playStoreVersion = playStoreResult.value.version;
      lastPlayStoreVersionCode = playStoreResult.value.versionCode;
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

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${ms}ms`));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

async function fetchPlayStoreVersion(): Promise<{
  version: string;
  versionCode: number | null;
} | null> {
  const auth = getGoogleAuth();
  if (!auth) {
    return null;
  }

  const { token } = await withTimeout(
    auth.getClient().then((client) => client.getAccessToken()),
    FETCH_TIMEOUT_MS,
    "Google OAuth token request",
  );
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
    const numericCodes = (activeRelease?.versionCodes ?? [])
      .map((c) => Number.parseInt(c, 10))
      .filter((c) => Number.isFinite(c));
    const maxVersionCode =
      numericCodes.length > 0 ? Math.max(...numericCodes) : null;
    const version = normalizedName || activeRelease?.versionCodes?.[0];
    if (!version) {
      throw new Error("No active release version found on production track");
    }
    return { version, versionCode: maxVersionCode };
  } finally {
    await fetch(`${ANDROID_PUBLISHER_BASE}/edits/${encodedEditId}`, {
      method: "DELETE",
      headers,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
      .then((res) => {
        if (!res.ok) {
          console.warn(`Failed to delete Play edit ${editId}: HTTP ${res.status}`);
        }
      })
      .catch((err) => {
        console.warn(`Failed to delete Play edit ${editId}:`, formatError(err));
      });
  }
}

async function fetchGitHubRelease(): Promise<GitHubRelease> {
  if (Date.now() < githubRateLimitedUntil) {
    throw new Error("GitHub API rate limit backoff active");
  }
  const response = await fetch(
    "https://api.github.com/repos/lanis-mobile/lanis/releases/latest",
    {
      headers: getGitHubHeaders(),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    },
  );
  if (!response.ok) {
    recordGitHubRateLimit(response);
    throw new Error(`HTTP ${response.status} ${response.statusText}`);
  }
  return parseGitHubRelease(await response.json());
}

function getGitHubHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "school-monitor-backend",
  };
  if (config.github.token) {
    headers.Authorization = `Bearer ${config.github.token}`;
  }
  return headers;
}

function parseGitHubRelease(raw: unknown): GitHubRelease {
  const json = raw as {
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

type ReleaseNotesCacheEntry = {
  release: GitHubRelease;
  fetchedAt: number;
};

const releaseNotesCache = new Map<string, ReleaseNotesCacheEntry>();
const releaseNotesNotFoundCache = new Map<string, number>();
const inFlightReleaseNotes = new Map<string, Promise<ReleaseNotesResult>>();
let githubRateLimitedUntil = 0;

function recordGitHubRateLimit(response: Response): void {
  const isRateLimited =
    response.status === 429 ||
    (response.status === 403 &&
      (response.headers.get("x-ratelimit-remaining") === "0" ||
        response.headers.has("retry-after")));
  if (!isRateLimited) return;

  const retryAfterSec = Number.parseInt(
    response.headers.get("retry-after") ?? "",
    10,
  );
  const resetEpochSec = Number.parseInt(
    response.headers.get("x-ratelimit-reset") ?? "",
    10,
  );
  let until = Date.now() + 60_000;
  if (Number.isFinite(retryAfterSec) && retryAfterSec > 0) {
    until = Date.now() + retryAfterSec * 1000;
  } else if (Number.isFinite(resetEpochSec) && resetEpochSec * 1000 > Date.now()) {
    until = resetEpochSec * 1000;
  }
  githubRateLimitedUntil = Math.max(githubRateLimitedUntil, until);
}

function setBoundedMap<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number) {
  if (!map.has(key) && map.size >= maxSize) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) {
      map.delete(oldestKey);
    }
  }
  map.set(key, value);
}

export type ReleaseNotesResult =
  | { status: "ok"; release: GitHubRelease; cachedAt: Date }
  | { status: "not_found" }
  | { status: "invalid" }
  | { status: "error" };

async function fetchGitHubReleaseByTag(
  tag: string,
): Promise<GitHubRelease | null> {
  const candidates = tag.startsWith("v") ? [tag] : [tag, `v${tag}`];
  for (const candidate of candidates) {
    if (Date.now() < githubRateLimitedUntil) {
      throw new Error("GitHub API rate limit backoff active");
    }
    const response = await fetch(
      `https://api.github.com/repos/lanis-mobile/lanis/releases/tags/${encodeURIComponent(candidate)}`,
      {
        headers: getGitHubHeaders(),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
    );
    if (response.status === 404) {
      continue;
    }
    if (!response.ok) {
      recordGitHubRateLimit(response);
      throw new Error(`HTTP ${response.status} ${response.statusText}`);
    }
    return parseGitHubRelease(await response.json());
  }
  return null;
}

export async function getReleaseNotes(
  version: string,
): Promise<ReleaseNotesResult> {
  const normalized = version.trim();
  if (!VERSION_TAG_RE.test(normalized)) {
    return { status: "invalid" };
  }

  const now = Date.now();
  const cached = releaseNotesCache.get(normalized);
  if (cached && now - cached.fetchedAt < RELEASE_NOTES_TTL_MS) {
    return {
      status: "ok",
      release: cached.release,
      cachedAt: new Date(cached.fetchedAt),
    };
  }

  const notFoundAt = releaseNotesNotFoundCache.get(normalized);
  if (
    notFoundAt !== undefined &&
    now - notFoundAt < RELEASE_NOTES_NOT_FOUND_TTL_MS
  ) {
    return { status: "not_found" };
  }

  const existing = inFlightReleaseNotes.get(normalized);
  if (existing) {
    return existing;
  }

  if (now < githubRateLimitedUntil) {
    if (cached) {
      return {
        status: "ok",
        release: cached.release,
        cachedAt: new Date(cached.fetchedAt),
      };
    }
    return { status: "error" };
  }

  if (inFlightReleaseNotes.size >= MAX_CONCURRENT_RELEASE_NOTES_FETCHES) {
    if (cached) {
      return {
        status: "ok",
        release: cached.release,
        cachedAt: new Date(cached.fetchedAt),
      };
    }
    return { status: "error" };
  }

  const promise = (async (): Promise<ReleaseNotesResult> => {
    try {
      const release = await fetchGitHubReleaseByTag(normalized);
      const fetchedAt = Date.now();
      if (!release) {
        setBoundedMap(
          releaseNotesNotFoundCache,
          normalized,
          fetchedAt,
          MAX_RELEASE_NOTES_NOT_FOUND_CACHE,
        );
        return { status: "not_found" };
      }
      releaseNotesNotFoundCache.delete(normalized);
      setBoundedMap(
        releaseNotesCache,
        normalized,
        { release, fetchedAt },
        MAX_RELEASE_NOTES_CACHE,
      );
      return { status: "ok", release, cachedAt: new Date(fetchedAt) };
    } catch (err) {
      console.warn(
        `Failed to fetch release notes for ${normalized}:`,
        formatError(err),
      );
      if (cached) {
        return {
          status: "ok",
          release: cached.release,
          cachedAt: new Date(cached.fetchedAt),
        };
      }
      return { status: "error" };
    } finally {
      inFlightReleaseNotes.delete(normalized);
    }
  })();

  inFlightReleaseNotes.set(normalized, promise);
  return promise;
}
