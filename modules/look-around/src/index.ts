import { optionalNativeModule } from "../../optional-native-module";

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

function errorCode(cause: unknown): unknown {
  return (cause as { code?: unknown } | undefined)?.code;
}

/** Throttling, a lost connection or a place without imagery: conditions a phone meets routinely, not failures. */
export function isExpectedLookAroundError(cause: unknown): boolean {
  const code = errorCode(cause);
  return typeof code === "string" && EXPECTED_CODES.has(code);
}

/** The phone has no room for the still, so further requests fail too until space is freed. */
export function isLookAroundStorageError(cause: unknown): boolean {
  return errorCode(cause) === "ERR_LOOK_AROUND_STORAGE_FULL";
}

const lookUp = optionalNativeModule<LookAround>("LookAround");

/** Undefined in builds without the native module, such as a dev client older than it. */
export function getLookAround(): LookAround | undefined {
  return lookUp() ?? undefined;
}
