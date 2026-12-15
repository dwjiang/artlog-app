import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

import { getSetting, removeSetting, setSetting } from "@/db/repos/settings";
import { useLocalOwner } from "@/lib/account/owner-store";
import { formatVisitStart } from "@/lib/journal/history";
import { useVisitWorks } from "@/lib/journal/use-visit-works";
import { reportError } from "@/lib/observability";
import { useVenue } from "@/lib/venue/use-venue";

import { VisitActivity } from "./visit-activity";
import { prepareVisitThumbnails, prepareWidgetFont, pruneVisitThumbnails } from "./widget-storage";

const THUMBNAIL_COUNT = 3;
const trackedKey = "visitActivity";
const dismissedKey = "visitActivityDismissed";

type TrackedActivity = { visitLocalId: string; activityId: string };

function readTracked(value: string | undefined): Partial<TrackedActivity> {
  try {
    return { ...JSON.parse(value ?? "{}") };
  } catch {
    return {};
  }
}

async function track(visitLocalId: string, activityId: string) {
  const value = JSON.stringify({ visitLocalId, activityId } satisfies TrackedActivity);
  if ((await getSetting(trackedKey)) !== value) await setSetting(trackedKey, value);
}

/**
 * Keeps one Live Activity in step with the open visit: started with the visit, updated with each save, ended when the
 * visit ends. On launch it adopts an activity left over from the previous process or ends it when no visit is open.
 * Once the activity started or adopted for a visit is gone, that visit gets no new one.
 */
export function VisitActivitySync() {
  const owner = useLocalOwner();
  const { visit, hydrated } = useVenue();
  const { works, loading, error } = useVisitWorks(visit?.localId, owner);
  const count = loading || error ? undefined : works.length;
  const since = visit ? formatVisitStart(visit.startedAt, visit.timeZone) : undefined;
  const localId = visit?.localId;
  const venueName = visit?.venueName;
  // Joined so the effect reruns only when the newest photos change, not on every query snapshot.
  const photos = works
    .flatMap((work) => (work.cropPath ? [work.cropPath] : []))
    .slice(0, THUMBNAIL_COUNT)
    .join("\n");
  // Native updates cannot be cancelled once started; finish them before applying the next visit snapshot.
  const writes = useRef(Promise.resolve());
  const deferredStart = useRef(false);
  const [resume, setResume] = useState(0);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active" && deferredStart.current) {
        deferredStart.current = false;
        setResume((value) => value + 1);
      }
    });
    return () => subscription.remove();
  }, []);
  useEffect(() => {
    deferredStart.current = false;
    let cancelled = false;
    let step = "end_stale";
    writes.current = writes.current
      .then(async () => {
        if (cancelled || !hydrated) return;
        if (!localId || !venueName || since === undefined || count === undefined) {
          if (localId) return;
          for (const activity of VisitActivity.getInstances()) {
            if (cancelled) return;
            await activity.end("immediate");
          }
          pruneVisitThumbnails([]);
          await removeSetting(trackedKey);
          await removeSetting(dismissedKey);
          return;
        }
        step = "dismissal";
        if ((await getSetting(dismissedKey)) === localId) {
          pruneVisitThumbnails([]);
          return;
        }
        // Without the font the extension falls back to the system face, which beats no activity.
        await prepareWidgetFont().catch((cause: unknown) => {
          reportError(cause, "visit.live-activity.font", { level: "warning" });
        });
        step = "thumbnails";
        const thumbnails = await prepareVisitThumbnails(photos ? photos.split("\n") : []);
        step = "dismissal";
        const tracked = readTracked(await getSetting(trackedKey));
        if (cancelled) return;
        // Use the same ActivityKit snapshot for dismissal and adoption. A dismissal can happen during preparation.
        const instances = VisitActivity.getInstances();
        if (
          tracked.visitLocalId === localId
          && !instances.some((activity) => activity.getId() === tracked.activityId)
        ) {
          await setSetting(dismissedKey, localId);
          await removeSetting(trackedKey);
          pruneVisitThumbnails([]);
          return;
        }
        const props = { venueName, count, since, thumbnails };
        const [adopted, ...extra] = instances;
        step = "end_extra";
        for (const activity of extra) {
          if (cancelled) return;
          await activity.end("immediate");
        }
        if (cancelled) return;
        if (adopted) {
          step = "update";
          await adopted.update(props);
          step = "track";
          await track(localId, adopted.getId());
        } else {
          // Preparation can outlive the foreground session; only creation requires visibility.
          if (AppState.currentState !== "active") {
            deferredStart.current = true;
            return;
          }
          step = "start";
          const started = VisitActivity.start(props, "artlog:///scan");
          step = "track";
          await track(localId, started.getId());
        }
        step = "prune";
        pruneVisitThumbnails(thumbnails);
      })
      .catch((cause: unknown) => {
        reportError(cause, "visit.live-activity", {
          level: "warning",
          data: { step, app_state: AppState.currentState },
        });
      });
    return () => {
      cancelled = true;
      deferredStart.current = false;
    };
  }, [owner, hydrated, localId, venueName, count, since, photos, resume]);
  return null;
}
