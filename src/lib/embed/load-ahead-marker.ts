import Constants from "expo-constants";
import { File, Paths } from "expo-file-system";

import { removeFileIfExists } from "@/lib/files/remove-file";
import { reportError } from "@/lib/observability";

// Holds the app build whose early load is running. One found at a later launch means the app was closed, killed or hung
// during that load. Written at once, because nothing after a load that hangs can be relied on to run.
const marker = () => new File(Paths.document, "model-load-ahead");

/** False when an early load of this app build never ended: that build does not try again. */
export function beginLoadAhead(): boolean {
  const file = marker();
  const build = Constants.platform?.ios?.buildNumber ?? "unknown";
  const stopped = `${build} stopped`;
  const left = file.exists ? file.textSync() : undefined;
  if (left === stopped) return false;
  if (left === build) {
    file.writeSync(stopped);
    reportError(new Error("The app ended during an early model load"), "embedding.load_ahead_unfinished", {
      level: "warning",
    });
    return false;
  }
  file.writeSync(build);
  return true;
}

export function endLoadAhead(): void {
  removeFileIfExists(marker());
}
