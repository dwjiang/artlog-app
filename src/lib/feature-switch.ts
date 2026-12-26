/** Features `APP_FEATURES_OFF` can switch off remotely; see docs/operations/app-updates.md. */
export type SwitchedFeature = "guideStreaming" | "modelLoadAhead";

let featuresOff: readonly unknown[] | undefined;

export function setFeaturesOff(list: unknown): void {
  featuresOff = Array.isArray(list) ? list : undefined;
}

/** A saved list never replaces one the server already sent. */
export function restoreFeaturesOff(saved: unknown): void {
  if (!featuresOff) setFeaturesOff(saved);
}

/** Read this when the feature starts, since the list can change while the app is open. Off until a list is known. */
export function isFeatureOff(name: SwitchedFeature): boolean {
  return featuresOff?.includes(name) ?? true;
}
