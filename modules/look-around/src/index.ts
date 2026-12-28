import { requireOptionalNativeModule } from "expo";

export type LookAround = {
  /**
   * A JPEG still of the Look Around scene nearest the coordinate, as a file URI that lasts until the app next starts;
   * null where Apple has no imagery. Sends the coordinate to Apple Maps.
   */
  snapshot(lat: number, lng: number, width: number, height: number): Promise<string | null>;
  /** Presents Apple's interactive Look Around viewer at the coordinate. */
  open(lat: number, lng: number): Promise<void>;
};

const EXPECTED_CODES = new Set([
  "ERR_LOOK_AROUND_THROTTLED",
  "ERR_LOOK_AROUND_UNREACHABLE",
  "ERR_LOOK_AROUND_NO_SCENE",
]);
const STORAGE_FULL = "ERR_LOOK_AROUND_STORAGE_FULL";

function errorCode(cause: unknown): unknown {
  return (cause as { code?: unknown } | undefined)?.code;
}

/** Throttling, a lost connection or a place without imagery: conditions a phone meets routinely, not failures. */
export function isExpectedLookAroundError(cause: unknown): boolean {
  const code = errorCode(cause);
  return typeof code === "string" && EXPECTED_CODES.has(code);
}

/** The phone has no room for the still, so further requests fail too until space is freed. */
export function isLookAroundStorageError(cause: unknown): cause is { code: typeof STORAGE_FULL } {
  return errorCode(cause) === STORAGE_FULL;
}

// Keeps absence too: every museum row asks on render, and Jest's lookup of a missing module is slow.
let native: LookAround | null | undefined;

/** Undefined in builds without the native module, such as a dev client older than it. */
export function getLookAround(): LookAround | undefined {
  if (native === undefined) native = requireOptionalNativeModule<LookAround>("LookAround");
  return native ?? undefined;
}
