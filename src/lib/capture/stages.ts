import type { FunctionArgs, FunctionReturnType } from "convex/server";

import type { api } from "../../../convex/_generated/api";
import type { CropContentBounds } from "../../../modules/vision-rect/src";

export type Quad = [[number, number], [number, number], [number, number], [number, number]];

export type PreparedPainting = {
  cropUri: string;
  corners: Quad;
  photoSize: { width: number; height: number };
  contentBounds: CropContentBounds;
  cropSize: number;
};

/** The crops of one photo. Only `candidates`, likeliest first, may stand for the scan; `wholeFrame` is only searched. */
export type PreparedCrops = { candidates: PreparedPainting[]; wholeFrame?: PreparedPainting };

export type Warper = {
  /**
   * Warps the likeliest crop first: the painting boundary, or the whole frame when an unguided photo's boundary is
   * missing or small. Then the alternatives recognition may prefer, such as a painting shown on a phone.
   * No candidates when a guided capture's boundary is not on the still.
   * Finds boundaries in preview coordinates and warps them from the upright photo; `turns` are clockwise
   * quarter turns from the preview, where `quad` was detected, to the upright photo.
   */
  warpCandidates(
    photoUri: string,
    quad: Quad | null,
    size: number,
    turns?: number,
    view?: { width: number; height: number },
  ): Promise<PreparedCrops>;
};

/** Index of the crop to identify among the candidates' vectors, the likeliest boundary first. */
export type CropRanker = (vectors: number[][]) => Promise<number>;

export type Triage = {
  check(cropUri: string): Promise<{ ok: true } | { ok: false; reason: "blur" | "glare"; message: string }>;
};

export type Embedder = {
  embed(cropUri: string): Promise<Float32Array>;
  modelVersion: string;
};

export type OrbExtractor = {
  extract(cropUri: string): Promise<{
    descriptors: ArrayBuffer;
    keypoints: ArrayBuffer;
    count: number;
  }>;
};

export type IdentifyResponse = FunctionReturnType<typeof api.identify.identify>;
export type CapturePayload = Omit<FunctionArgs<typeof api.identify.identify>, "scope"> & {
  owner: string;
  scope?: string;
  photoUri: string;
  cropUri: string;
  cropCorners: Quad;
  contentBounds: CropContentBounds;
  visitLocalId?: string;
};
/** Another crop of the photo, searched and verified alongside the scan's own. */
export type AlternateCrop = NonNullable<CapturePayload["alternates"]>[number];
export type VenueContext = Pick<CapturePayload, "venueId" | "visitId" | "visitLocalId">;
export type CaptureInput = Pick<CapturePayload, "capturedAt"> & {
  photoUri: string;
  quad: Quad | null;
  source: "camera" | "library";
  /** Clockwise quarter turns from the preview to a camera photo taken with the phone turned against it. */
  turns?: number;
  /** The preview a camera photo was framed on. */
  view?: { width: number; height: number };
  /** The museum and visit the capture belongs to. A location fix can take seconds, so the photo is cropped meanwhile. */
  context?: Promise<VenueContext>;
};
export type CaptureTimings = Partial<
  Record<"warp" | "embed" | "rank" | "alternates" | "triage" | "orb" | "identify" | "enqueue", number>
> & {
  total: number;
};
export type CaptureResult = (
  | { kind: "retake"; reason: "boundary" | "blur" | "glare"; message: string }
  | {
      kind: "sent";
      scanId: IdentifyResponse["scanId"];
      response: IdentifyResponse;
    }
  | { kind: "queued"; localId: string }
) & { timings: CaptureTimings };

/** The local capture store: every capture is persisted before any network call. */
export type CaptureStore = {
  /** Moves the photo and crop into place and inserts the row; `identifying` claims it for the inline identify. */
  enqueue(payload: CapturePayload, status: "queued" | "identifying"): Promise<void>;
  recordResult(localId: string, response: IdentifyResponse, owner?: string): Promise<void>;
  /** Returns the row to the queue after the inline identify failed, so the flusher retries it. */
  requeue(localId: string, error: string, owner?: string): Promise<void>;
};

export type CaptureDependencies = {
  warper: Warper;
  triage: Triage;
  embedder: Embedder;
  orb: OrbExtractor;
  identify: (payload: CapturePayload) => Promise<IdentifyResponse>;
  /** Online only; without it, the likeliest boundary is identified. */
  rankCrops?: (vectors: number[][], venueId: CapturePayload["venueId"]) => Promise<number>;
  isOnline: () => boolean;
  /** Cancels an abandoned attempt before persistence begins. */
  isCurrent?: () => boolean;
  recognizeOffline?: (payload: CapturePayload) => Promise<void>;
  /** Syncs a visit's pending edits before identification uses its museum, including visits with an existing remote ID. */
  resolveVisitId?: (visitLocalId: string) => Promise<CapturePayload["visitId"]>;
  store: CaptureStore;
  /** Retain presentation images before enqueue moves their files. Visual errors must not fail capture. */
  onPrepared?: (painting: PreparedPainting) => Promise<void>;
};

export type CaptureOptions = { inputSize: number; modelVersion: string };

// An identify request still pending after this long is reported as stalled; the request itself keeps waiting.
export const IDENTIFY_STALL_MS = 20_000;
