import type { ExploreCatalog } from "./types";

/** A live read behind an Explore page. */
export type ExploreRead = { error?: Error; refresh: () => void };

export type ExploreView<T = ExploreCatalog> = (
  | { status: "ready"; data: T }
  | { status: "loading" | "offline" | "error" | "empty"; data?: undefined }
) & { retry: () => void };

/**
 * Offline counts only while nothing has loaded, and any failed read outranks loaded data. Retry refreshes every read
 * that failed, so one press recovers a page more than one failure broke.
 */
export function exploreView<T>(
  data: T | undefined,
  reads: readonly ExploreRead[],
  { offline, empty = false }: { offline: boolean; empty?: boolean },
): ExploreView<T> {
  const failed = reads.filter((read) => read.error);
  const retry = () => {
    for (const read of failed) read.refresh();
  };
  if (offline && !data) return { status: "offline", retry };
  if (failed.length > 0) return { status: "error", retry };
  if (empty) return { status: "empty", retry };
  return data ? { status: "ready", data, retry } : { status: "loading", retry };
}
