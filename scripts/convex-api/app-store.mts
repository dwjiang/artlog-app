const lookup = "https://itunes.apple.com/lookup?bundleId=app.artlog.ios&country=us";

export type AppStoreRelease = { version: string; releasedAt: number };

/** The version the public App Store currently offers, and when Apple released it. */
export async function appStoreRelease(): Promise<AppStoreRelease> {
  const response = await fetch(lookup, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`App Store lookup answered ${response.status}`);
  const { results } = (await response.json()) as {
    results: { version?: string; currentVersionReleaseDate?: string }[];
  };
  const { version, currentVersionReleaseDate } = results[0] ?? {};
  const releasedAt = Date.parse(currentVersionReleaseDate ?? "");
  if (!version || Number.isNaN(releasedAt)) throw new Error("App Store lookup did not find Artlog's current release");
  return { version, releasedAt };
}
