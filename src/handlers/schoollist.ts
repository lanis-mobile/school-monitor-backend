export type School = {
  id: string;
  name: string;
  city: string;
  bezirk: string;
  bezirk_id: string;
};

const SCHOOL_LIST_TTL_MS = 2 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;

export const schoolList: {
  schools: School[];
  timestamp?: Date;
} = {
  schools: [],
};

let inFlightRefresh: Promise<void> | null = null;

async function refreshSchoolList(): Promise<void> {
  try {
    const response = await fetch(
      "https://startcache.schulportal.hessen.de/exporteur.php?a=schoollist",
      { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) },
    );
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`);
    }
    const responseJson = (await response.json()) as Array<{
      Id: string;
      Name: string;
      Schulen: Array<{ Id: string; Name: string; Ort: string }>;
    }>;
    const converted = responseJson.map((bezirk) =>
      bezirk.Schulen.map(
        (schoolData): School => ({
          id: schoolData.Id,
          name: schoolData.Name,
          city: schoolData.Ort,
          bezirk: bezirk.Name,
          bezirk_id: bezirk.Id,
        }),
      ),
    );
    schoolList.schools = converted.flat();
    schoolList.timestamp = new Date();
  } catch (err) {
    console.warn(
      "Failed to refresh school list, using cached data:",
      err instanceof Error ? err.message : err,
    );
  }
}

export async function getSchool(schoolID: string) {
  const isStale =
    schoolList.schools.length === 0 ||
    !schoolList.timestamp ||
    Date.now() - schoolList.timestamp.getTime() > SCHOOL_LIST_TTL_MS;

  if (isStale) {
    if (!inFlightRefresh) {
      inFlightRefresh = refreshSchoolList().finally(() => {
        inFlightRefresh = null;
      });
    }
    await inFlightRefresh;
  }

  const result = schoolList.schools.find((school) => school.id === schoolID);
  return result || null;
}
