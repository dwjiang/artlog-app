import { Paths } from "expo-file-system";
import { Platform } from "react-native";

export function sqliteOpenFailureStorage(error: unknown): string | undefined {
  try {
    if (Platform.OS !== "ios") return;
    for (let depth = 0; depth < 5 && error instanceof Error; depth++, error = error.cause) {
      if (
        "code" in error
        && error.code === "ERR_INTERNAL_SQLITE_ERROR"
        && /\bError code 14: unable to open database file\b/i.test(error.message)
      ) {
        try {
          const bytes = Paths.availableDiskSpace;
          if (!Number.isFinite(bytes) || bytes < 0) return "unavailable";
          if (bytes < 10 * 1024 ** 2) return "under-10-mib";
          return bytes < 100 * 1024 ** 2 ? "10-to-99-mib" : "100-mib-or-more";
        } catch {
          return "unavailable";
        }
      }
    }
  } catch {
    // A diagnostic must not interfere with reporting the original failure or retrying.
  }
}
