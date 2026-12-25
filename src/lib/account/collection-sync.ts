import { useAuthToken } from "@convex-dev/auth/react";
import { useQuery } from "convex/react";
import { Paths } from "expo-file-system";
import { addNetworkStateListener } from "expo-network";
import { useEffect } from "react";
import { AppState } from "react-native";

import { albumMediaPending, selectArtworkPhotos } from "@/db/repos/artwork-album";
import { claimLocalJournal } from "@/db/repos/journal-claim";
import * as savedWorks from "@/db/repos/saved-works";
import { getSetting, setSetting } from "@/db/repos/settings";
import * as visits from "@/db/repos/visits";
import { convex } from "@/lib/convex-client";
import { removeUnreferencedPhotos } from "@/lib/files/unreferenced-photos";
import {
  convexErrorCode,
  isNetworkError,
  isTransientError,
  rateLimitRetryAfterMs,
  SyncUnavailableError,
} from "@/lib/network-error";
import { hasInternetSignal } from "@/lib/network-state";
import { reportError } from "@/lib/observability";
import { createStuckRetryTracker } from "@/lib/stuck-retry-tracker";
import { useDeviceReady } from "@/lib/use-device-ready";
import { applyVenueMetadata, openVenueDb } from "@/lib/venue/venue-db";

import { api } from "../../../convex/_generated/api";
import { syncArtworkAlbums } from "./album-sync";
import { anonymousOwner, captureOwner, getLocalOwner, invalidateOwnerIdentity, switchOwner } from "./owner-store";
import { restorePhotos } from "./photo-restore";
import { syncCollectionPhotos } from "./photo-sync";
import { downloadCollectionPhoto, removePhotoFile, uploadCollectionPhoto } from "./photo-transfer";
import { syncSavedRecognition } from "./recognition-sync";
import { syncJournal, type SyncContext } from "./sync";
import { onCollectionChange } from "./sync-events";

let context: SyncContext | null = null;
let generation = 0;
let paused = false;
let authToken: string | null = null;

type Queue = {
  label: string;
  operation: "sync.photos" | "sync.journal" | "sync.recognition";
  run: (context: SyncContext, token: string, isCurrent: () => boolean) => Promise<void>;
  running: Promise<void> | null;
  requested: boolean;
  timer?: ReturnType<typeof setTimeout>;
  failures: number;
  retryAt: number;
  stage: string;
  reportedFailures: Set<string>;
  stuck: ReturnType<typeof createStuckRetryTracker>;
  // Server answers that are validation errors for a person's request but leave a background batch stuck forever.
  rejections?: readonly string[];
};

const RETRY_BASE_MS = 30_000;
// The server names the moment its next call frees up. Waiting longer frees several, so a restore is not turned away
// after every one.
const RATE_LIMIT_WAIT_MS = 10_000;
const RETRY_MAX_MS = 15 * 60_000;

function sqliteOpenFailureStorage(error: unknown): string | undefined {
  try {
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

// A rejected batch fails the same way on every retry: report each new failure, then a few repeats, not every retry.
function reportQueueFailure(queue: Queue, error: unknown): void {
  const kind = convexErrorCode(error) ?? (error instanceof Error ? `${error.name}:${error.message}` : "unknown");
  const data = { stage: queue.stage, failures: queue.failures };
  if (!queue.reportedFailures.has(kind) || queue.failures === 5 || queue.failures === 20) {
    queue.reportedFailures.add(kind);
    const freeStorage =
      queue.operation === "sync.journal" || (queue.operation === "sync.photos" && queue.stage === "albums")
        ? sqliteOpenFailureStorage(error)
        : undefined;
    reportError(error, queue.operation, {
      data: freeStorage ? { ...data, freeStorage } : data,
      alwaysReport: queue.rejections,
    });
  }
  reportIfStuck(queue, error);
}

function reportIfStuck(queue: Queue, error: unknown): void {
  if (!queue.stuck.recordFailure(error)) return;
  reportError(new Error(`${queue.label} is stuck`), `${queue.operation}.stuck`, {
    level: "warning",
    data: {
      stage: queue.stage,
      failures: queue.failures,
      code: convexErrorCode(error) ?? (error instanceof Error ? error.name : "unknown"),
    },
  });
}

function schedule(queue: Queue, delay: number): void {
  queue.requested = true;
  clearTimeout(queue.timer);
  // Local changes never shorten a failure backoff, so a persistent server error cannot retry on every save.
  queue.timer = setTimeout(
    () => {
      queue.timer = undefined;
      void flush(queue);
    },
    Math.max(delay, queue.retryAt - Date.now()),
  );
}

function clearFailures(queue: Queue): void {
  queue.failures = 0;
  queue.retryAt = 0;
  queue.reportedFailures.clear();
  queue.stuck.reset();
}

function retryDelay(queue: Queue, error: unknown): number {
  const retryAfter = rateLimitRetryAfterMs(error);
  if (retryAfter !== undefined) {
    reportIfStuck(queue, error);
    return Math.max(retryAfter, RATE_LIMIT_WAIT_MS);
  }
  queue.failures++;
  reportQueueFailure(queue, error);
  return Math.min(RETRY_BASE_MS * 2 ** (queue.failures - 1), RETRY_MAX_MS);
}

function ready(): { context: SyncContext; token: string } | null {
  return !paused && context && authToken && AppState.currentState === "active" ? { context, token: authToken } : null;
}

/** Scheduled runs retry on their own; the resolved failure lets a direct caller rethrow it instead. */
async function flush(queue: Queue): Promise<unknown> {
  const session = ready();
  if (queue.running || !session) return;
  const current = generation;
  const isCurrent = () => generation === current && !paused;
  queue.requested = false;
  clearTimeout(queue.timer);
  queue.timer = undefined;
  let failure: unknown;
  queue.running = queue
    .run(session.context, session.token, isCurrent)
    .then(() => {
      if (isCurrent()) clearFailures(queue);
    })
    .catch((error: unknown) => {
      failure = error;
      if (!isCurrent()) return;
      console.warn(`${queue.label} will retry`, error);
      queue.retryAt = Date.now() + retryDelay(queue, error);
      schedule(queue, 0);
    })
    .finally(() => {
      queue.running = null;
      if (queue.requested && !queue.timer) schedule(queue, 500);
    });
  await queue.running;
  return failure;
}

// Skip only the paths this transfer pass couldn't decode. A replacement still needs to upload.
const unreadableCropPaths = new Set<string>();
// Photo transfers run in their own queue so a large backlog never delays note, deletion or import sync.
const transfers: Queue = {
  label: "Photo transfer",
  operation: "sync.photos",
  running: null,
  requested: false,
  failures: 0,
  retryAt: 0,
  stage: "albums",
  reportedFailures: new Set(),
  stuck: createStuckRetryTracker(),
  rejections: ["album_full"],
  run: async (context, token, isCurrent) => {
    unreadableCropPaths.clear();
    let failure: unknown;
    let photosFailed = false;
    transfers.stage = "albums";
    const onRows = () => {
      transfers.stuck.reset();
      schedule(restore, 0);
    };
    await syncArtworkAlbums(context, token, isCurrent, onRows).catch((error: unknown) => {
      if (!isCurrent()) return;
      if (isTransientError(error)) throw error;
      failure = error;
    });
    if (!isCurrent()) return;
    transfers.stage = "photos";
    await syncCollectionPhotos(
      {
        ...savedWorks,
        listPhotoTransfers: (_owner, afterLocalId) => savedWorks.listPhotoTransfers(context.owner, afterLocalId),
        getSavedWork: (id) => savedWorks.getSavedWork(id, context.owner),
        updatePhotoTransfer: (id, fields, _owner, expected) =>
          savedWorks.updatePhotoTransfer(id, fields, context.owner, expected),
        listDeletedPhotoFiles: () => savedWorks.listDeletedPhotoFiles(context.owner),
        clearDeletedPhotoPaths: (id) => savedWorks.clearDeletedPhotoPaths(id, context.owner),
        upload: async (localId, kind, path) => {
          const work = await savedWorks.getSavedWork(localId, context.owner);
          const original =
            work?.cropPath === path && work.cropPhotoLocalId
              ? selectArtworkPhotos(localId, context.owner)
                  .all()
                  .find((photo) => photo.localId === work.cropPhotoLocalId)
              : undefined;
          return uploadCollectionPhoto(token, context.scope, localId, kind, path, isCurrent, original?.localId);
        },
        download: (localId, kind, storageId) => downloadCollectionPhoto(token, context.scope, localId, kind, storageId),
        removeFile: removePhotoFile,
        onUnreadableCrop: (path) => unreadableCropPaths.add(path),
      },
      isCurrent,
    ).catch((error: unknown) => {
      if (failure !== undefined) {
        const freeStorage = sqliteOpenFailureStorage(failure);
        reportError(failure, "sync.photos", {
          data: { stage: "albums", ...(freeStorage ? { freeStorage } : {}) },
          alwaysReport: transfers.rejections,
        });
      }
      failure = error;
      photosFailed = true;
    });
    if (failure !== undefined) {
      if (!photosFailed) transfers.stage = "albums";
      throw failure;
    }
  },
};
// Bringing back a large collection takes minutes, so its downloads never hold up this phone's own uploads.
const restore: Queue = {
  label: "Photo download",
  operation: "sync.photos",
  running: null,
  requested: false,
  failures: 0,
  retryAt: 0,
  stage: "restore",
  reportedFailures: new Set(),
  stuck: createStuckRetryTracker(),
  run: (context, token, isCurrent) =>
    restorePhotos(context, token, isCurrent, () => {
      // Longer waits are for a server that sends nothing. One that still sends some is asked for the rest soon.
      restore.failures = 0;
      restore.stuck.reset();
    }),
};
// Saved-scan uploads get their own queue too: flushCollectionMedia waits on transfers, never on this backlog.
const recognition: Queue = {
  label: "Saved scan upload",
  operation: "sync.recognition",
  running: null,
  requested: false,
  failures: 0,
  retryAt: 0,
  stage: "upload",
  reportedFailures: new Set(),
  stuck: createStuckRetryTracker(),
  run: (context, _token, isCurrent) => syncSavedRecognition(context, isCurrent),
};
const sync: Queue = {
  label: "Collection sync",
  operation: "sync.journal",
  running: null,
  requested: false,
  failures: 0,
  retryAt: 0,
  stage: "claim",
  reportedFailures: new Set(),
  stuck: createStuckRetryTracker(),
  rejections: ["invalid_visit", "invalid_save", "invalid_venue", "not_found"],
  run: async (context, _token, isCurrent) => {
    try {
      sync.stage = "claim";
      if (context.accountId) await completeJournalClaim(context, isCurrent);
      if (!isCurrent()) return;
      sync.stage = "sync";
      await syncJournal(
        {
          ...savedWorks,
          ...visits,
          applyVenues: async (venues) => {
            if (venues.length === 0 || !isCurrent()) return;
            const db = await openVenueDb();
            if (isCurrent()) await applyVenueMetadata(db, venues);
          },
          getCheckpoint: () => getSetting(`journalSync:${context.owner}`),
          setCheckpoint: async (value) => {
            await setSetting(`journalSync:${context.owner}`, value);
            // A large restore is refused many times on its way; it is stuck only if no page is stored in between.
            sync.stuck.reset();
          },
          sync: (args) => convex.mutation(api.sync.syncJournal, args),
          removeUnreferencedPhotos,
        },
        context,
        isCurrent,
      );
    } catch (error) {
      if (!isNetworkError(error)) scheduleMedia(context, isCurrent);
      throw error;
    }
    scheduleMedia(context, isCurrent);
  },
};

// Media queues move only what belongs to saves the server already has, so a rejected journal batch holds back its own
// saves' media and nothing else. Until an account claim finishes, the owner has no scope and the media must wait.
function scheduleMedia(context: SyncContext, isCurrent: () => boolean): void {
  const session = captureOwner();
  if (!isCurrent() || session.owner !== context.owner || session.scope !== context.scope) return;
  schedule(restore, 0);
  schedule(transfers, 0);
  schedule(recognition, 0);
}

export async function completeJournalClaim(
  account: Pick<SyncContext, "accountId" | "scope">,
  isCurrent = captureOwner().isCurrent,
): Promise<void> {
  if (!account.accountId) return;
  let claim;
  do {
    claim = await convex.mutation(api.journalClaims.resume, {
      scope: account.scope,
    });
    if (!isCurrent()) return;
  } while (!claim.complete);
  const owner = `account:${account.accountId}`;
  // The local claim persists the active owner in the transaction that moves the rows.
  if (claim.claimId) await claimLocalJournal(anonymousOwner(), owner, claim.claimId);
  else await setSetting("activeJournalOwner", owner);
  if (!isCurrent()) return;
  switchOwner(owner, account.scope);
}

const queues = [sync, restore, transfers, recognition];

function scheduleSync(delay = 500): void {
  schedule(sync, delay);
}

// Foreground and reconnect are fresh chances to succeed; a repeated failure resumes the longer backoff.
function retrySync(): void {
  for (const queue of queues) queue.retryAt = 0;
  scheduleSync();
}

function stop(): void {
  generation++;
  unreadableCropPaths.clear();
  for (const queue of queues) {
    clearTimeout(queue.timer);
    queue.timer = undefined;
  }
}

export function pauseCollectionSync(): void {
  paused = true;
  invalidateOwnerIdentity();
  stop();
}

/** Runs one journal sync now and rejects the way the sync did, so callers keep the server's error classification. */
export async function flushJournal(): Promise<void> {
  const current = generation;
  while (sync.running) await sync.running;
  if (current !== generation || !ready()) throw new SyncUnavailableError();
  const failure = await flush(sync);
  if (current !== generation || !ready()) throw new SyncUnavailableError();
  if (failure !== undefined) throw failure;
}

async function journalPending(owner: string): Promise<boolean> {
  return (await savedWorks.listUnsynced(owner)).length > 0 || (await visits.listUnsyncedVisits(owner)).length > 0;
}

/**
 * Syncs the journal, album rows and photo bytes before an action publishes references to them. A transfer failure
 * fails the caller only while something it depends on is still missing; an unrelated stuck photo keeps retrying alone.
 * Each sync round trip spends a shared rate-limit token, so a caller with nothing pending makes no request at all.
 */
export async function flushCollectionMedia(dependsOn: Parameters<typeof albumMediaPending>[1] = {}): Promise<void> {
  const current = generation;
  const session = ready();
  if (!session) throw new SyncUnavailableError();
  const { owner } = session.context;
  const pending = albumMediaPending(owner, dependsOn) || (await journalPending(owner));
  if (current !== generation || !ready()) throw new SyncUnavailableError();
  if (!pending) {
    return;
  }
  await flushJournal();
  while (transfers.running) await transfers.running;
  if (current !== generation || !ready()) throw new SyncUnavailableError();
  const failure = await flush(transfers);
  if (current !== generation || !ready()) throw new SyncUnavailableError();
  if (albumMediaPending(owner, dependsOn, unreadableCropPaths)) {
    // A clean transfer run that still leaves the media missing will not change on a retry.
    if (failure === undefined) {
      reportError(new Error("Photos still missing after a clean transfer"), "sync.media_stuck", {
        level: "warning",
        data: { transfer_failures: transfers.failures },
      });
    }
    throw failure ?? new SyncUnavailableError();
  }
}

export function resumeCollectionSync(): void {
  paused = false;
  if (context && !context.accountId && context.owner === getLocalOwner()) {
    switchOwner(context.owner, context.scope);
  }
  scheduleSync();
}

export function CollectionSync(): null {
  const token = useAuthToken();
  const ready = useDeviceReady();
  const device = useQuery(api.devices.me, ready ? {} : "skip");
  const account = useQuery(api.accounts.me, ready ? {} : "skip");
  const deviceId = device?.deviceId;
  const scope = account?.scope;
  const accountId = account?.accountId;
  const signedIn = !!token;
  useEffect(() => {
    authToken = token;
    if (!context) return;
    // Runs holding the previous token stop at their next step; failure backoff and reports stay with the account.
    generation++;
    scheduleSync();
  }, [token]);
  useEffect(() => {
    generation++;
    context =
      deviceId && scope && accountId !== undefined && signedIn
        ? {
            deviceId,
            scope,
            accountId,
            owner: accountId ? `account:${accountId}` : anonymousOwner(),
          }
        : null;
    if (context) {
      if (context.accountId) {
        // The account scope is usable only once its claim finished; a token refresh alone leaves it valid.
        const current = captureOwner();
        if (current.owner !== context.owner || current.scope !== scope) {
          switchOwner(getLocalOwner());
        }
      } else {
        switchOwner(context.owner, paused ? undefined : scope);
        void setSetting("activeJournalOwner", context.owner).catch((error: unknown) =>
          reportError(error, "sync.persist_owner"),
        );
      }
      scheduleSync();
    } else {
      switchOwner(getLocalOwner());
    }
    return () => {
      stop();
      for (const queue of queues) clearFailures(queue);
      context = null;
    };
  }, [deviceId, scope, accountId, signedIn]);
  useEffect(() => {
    const unsubscribe = onCollectionChange(() => scheduleSync());
    const foreground = AppState.addEventListener("change", (state) => {
      if (state === "active") retrySync();
    });
    const network = addNetworkStateListener((state) => {
      if (hasInternetSignal(state)) retrySync();
    });
    return () => {
      unsubscribe();
      foreground.remove();
      network.remove();
    };
  }, []);
  return null;
}
