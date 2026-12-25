import { addNetworkStateListener, getNetworkStateAsync } from "expo-network";
import { AppState } from "react-native";

import * as pending from "@/db/repos/pending-scans";
import { captureOwner, getLocalOwner } from "@/lib/account/owner-store";
import { snapScanCrop } from "@/lib/capture/edit-crop";
import { extractFeatures, orb } from "@/lib/capture/features";
import { isLabelCapture } from "@/lib/capture/photo-draft";
import { IDENTIFY_STALL_MS, type CaptureStore, type IdentifyResponse } from "@/lib/capture/stages";
import { convex } from "@/lib/convex-client";
import { connectionDiagnostics } from "@/lib/convex-connection";
import { embedder } from "@/lib/embed/embedder";
import { captureFileUri, persistCapture, scanPreviewPath } from "@/lib/files/photos";
import { removeFile } from "@/lib/label/crop";
import { isFinalLabelCode, LabelFlowError } from "@/lib/label/flow";
import { runLabelFlowForScan } from "@/lib/label/label-deps";
import { errorMessage, isTransientError } from "@/lib/network-error";
import { hasInternetSignal, isOffline } from "@/lib/network-state";
import { reportError } from "@/lib/observability";
import { reportIfStalled } from "@/lib/stall-report";
import { resolveScanVisit } from "@/lib/venue/visit-sync";
import { TimeoutError } from "@/lib/with-timeout";
import model from "@/shared/model/model-version.json";

import { api } from "../../../convex/_generated/api";
import { createFlusher } from "./flush";

/** `unsupported_version` stays with its crop so the updated app can re-embed it locally. */
export async function recordResult(
  localId: string,
  response: IdentifyResponse,
  owner = getLocalOwner(),
): Promise<void> {
  if (response.status === "unsupported_version") {
    await pending.markFailed(localId, response.error ?? "Update the app to identify.", response.scanId, owner);
  } else {
    if (response.outcome !== "miss") {
      try {
        await snapScanCrop(localId, response.best, owner);
      } catch (error) {
        if (!(error instanceof TimeoutError) && !isTransientError(error)) {
          reportError(error, "capture.snap_crop", { level: "warning" });
        }
      }
    }
    await pending.markIdentified(localId, response.scanId, owner);
  }
}

export const captureStore: CaptureStore = {
  async enqueue(payload, status) {
    const current = captureOwner();
    if (payload.owner !== current.owner) {
      throw new Error("Journal owner changed");
    }
    const files = await persistCapture({
      localId: payload.localId,
      photoUri: payload.photoUri,
      cropUri: payload.cropUri,
      contentBounds: payload.contentBounds,
    });
    try {
      if (!current.isOwnerCurrent()) throw new Error("Journal owner changed");
      await pending.enqueuePendingScan(
        {
          localId: payload.localId,
          ...files,
          cropCorners: payload.cropCorners,
          modelCropGeometry: { corners: payload.cropCorners, contentBounds: payload.contentBounds },
          vector: payload.vector,
          descriptors: payload.descriptors,
          keypoints: payload.keypoints,
          alternates: payload.alternates,
          modelVersion: payload.modelVersion,
          attemptModelVersion: payload.modelVersion,
          venueId: payload.venueId,
          visitId: payload.visitId,
          visitLocalId: payload.visitLocalId,
          capturedAt: payload.capturedAt,
          status,
          createdAt: Date.now(),
        },
        payload.owner,
      );
    } catch (error) {
      for (const path of [files.photoPath, files.cropPath, scanPreviewPath(files.cropPath)]) {
        removeFile(captureFileUri(path));
      }
      throw error;
    }
    if (status === "queued") void flushQueue();
  },
  recordResult,
  async requeue(localId, error, owner = getLocalOwner()) {
    await pending.recordAttemptFailure(localId, error, { countAttempt: false }, owner);
    void flushQueue();
  },
};

function makeFlusher() {
  const current = captureOwner();
  const { owner } = current;
  return createFlusher({
    isCurrent: current.isCurrent,
    isLabelCapture,
    getPendingScan: (id) => pending.getPendingScan(id, owner),
    listFlushable: (version) => pending.listFlushable(version, owner),
    listPendingLabels: () => pending.listPendingLabels(owner),
    recordLabelFailure: (id, error, options) => pending.recordLabelFailure(id, error, options, owner),
    isFinalLabelError: (error) => isFinalLabelCode(errorMessage(error)),
    clearPendingLabel: async (localId, label) => {
      await pending.clearPendingLabel(localId, label, owner);
      if (label.labelPhotoPath) {
        removeFile(captureFileUri(label.labelPhotoPath));
      }
    },
    markIdentifying: (id) => pending.markIdentifying(id, owner),
    recordResult: (id, response) => recordResult(id, response, owner),
    recordFailure: (id, error, options) => pending.recordAttemptFailure(id, error, options, owner),
    resetAttemptsForModel: (id, version) => pending.resetAttemptsForModel(id, version, owner),
    updateFeatures: (id, features) => pending.updateFeatures(id, features, owner),
    resolveVisitId: resolveScanVisit,
    identify: (args) => {
      if (!current.isCurrent() || !current.scope) {
        throw new Error("Journal owner changed");
      }
      return reportIfStalled(
        convex.action(api.identify.identify, { ...args, scope: current.scope }),
        "queue.identify_stalled",
        IDENTIFY_STALL_MS,
        { requiresNetwork: true, data: connectionDiagnostics },
      );
    },
    runLabelFlow: async (scanId, label) => {
      try {
        await runLabelFlowForScan(scanId, {
          labelPhotoUri: label.labelPhotoPath ? captureFileUri(label.labelPhotoPath) : undefined,
          qrUrl: label.qrUrl,
        });
      } catch (error) {
        // Preserve transport/quota errors for the worker's retry policy.
        throw error instanceof LabelFlowError ? (error.cause ?? new Error(error.code)) : error;
      }
    },
    reembed: (cropPath) => extractFeatures(captureFileUri(cropPath), { embedder, orb }),
    isOnline: async () => current.isCurrent() && !!current.scope && !isOffline(await getNetworkStateAsync()),
    modelVersion: model.modelVersion,
  });
}
let flusher: ReturnType<typeof createFlusher> | undefined;
export const flushQueue = () => flusher?.flush() ?? Promise.resolve();
const retryQueue = () => flusher?.retry() ?? Promise.resolve();

export async function retryPendingScan(localId: string): Promise<void> {
  await pending.retryPendingScan(localId);
  await retryQueue();
}

export async function retryPendingLabel(localId: string): Promise<void> {
  await pending.retryPendingLabel(localId);
  await retryQueue();
}

export async function discardPendingLabel(localId: string): Promise<void> {
  const owner = getLocalOwner();
  const row = await pending.getPendingScan(localId, owner);
  if (!row) return;
  await pending.clearPendingLabel(
    localId,
    {
      labelPhotoPath: row.labelPhotoPath ?? undefined,
      qrUrl: row.qrUrl ?? undefined,
    },
    owner,
  );
  if (row.labelPhotoPath) removeFile(captureFileUri(row.labelPhotoPath));
}

/** Flushes now and retries on reconnect and on foreground; the flusher's own backoff covers failures in between. */
export function startQueueFlusher(): () => void {
  let active = true;
  const currentFlusher = makeFlusher();
  flusher = currentFlusher;
  const recovery = pending.requeueInterrupted().catch((error: unknown) => {
    reportError(error, "queue.recover");
    console.warn("Could not requeue interrupted scans", error);
  });
  void recovery.then(() => {
    if (active) return currentFlusher.start();
  });
  const network = addNetworkStateListener((state) => {
    if (hasInternetSignal(state)) void retryQueue();
  });
  const appState = AppState.addEventListener("change", (state) => {
    if (state === "active") void retryQueue();
  });
  return () => {
    active = false;
    network.remove();
    appState.remove();
    currentFlusher.stop();
    if (flusher === currentFlusher) flusher = undefined;
  };
}
