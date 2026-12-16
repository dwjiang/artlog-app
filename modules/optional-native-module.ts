import { requireOptionalNativeModule } from "expo";

/**
 * Looks the native module up on the first call and keeps the answer, absence included: a build's native modules do not
 * change while the app runs.
 */
export function optionalNativeModule<T>(name: string): () => T | null {
  let lookup: { native: T | null } | undefined;
  return () => (lookup ??= { native: requireOptionalNativeModule<T>(name) }).native;
}
