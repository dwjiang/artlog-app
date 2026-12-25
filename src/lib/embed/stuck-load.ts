import { AppState } from "react-native";

/** A load takes about four seconds on an iPhone 16 Pro, so one that needs this long is taken for stuck. */
export const STUCK_LOAD_MS = 30_000;

/** Core ML can hold every other load of the process behind one that hangs, so only a restart of the app helps. */
export class StuckLoadError extends Error {
  constructor() {
    super("The recognition model never finished loading");
    this.name = "StuckLoadError";
  }
}

/**
 * Rejects when `task` has waited `STUCK_LOAD_MS` and `isLoading` still holds. iOS pauses a load in the background, so
 * the wait starts over when the app returns to the front.
 */
export function rejectIfStuck<T>(task: Promise<T>, isLoading: () => boolean): Promise<T> {
  let stop = () => {};
  const stuck = new Promise<never>((_, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (isLoading()) reject(new StuckLoadError());
      }, STUCK_LOAD_MS);
    };
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") wait();
      else if (state === "background") clearTimeout(timer);
    });
    stop = () => {
      clearTimeout(timer);
      subscription.remove();
    };
    wait();
  });
  return Promise.race([task, stuck]).finally(stop);
}
