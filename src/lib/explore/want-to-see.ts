import { useMutation } from "convex/react";
import { useMemo } from "react";
import { Linking } from "react-native";

import { useServerScope } from "@/lib/account/owner-store";
import { isNetworkError } from "@/lib/network-error";
import { reminderDay, reminderTimes } from "@/lib/notifications/exhibition-reminders";
import { offerNotifications } from "@/lib/notifications/offer";
import { notificationPermission } from "@/lib/notifications/permission";
import { getNotificationPreferences } from "@/lib/notifications/preferences";
import { reportError } from "@/lib/observability";
import { useSocialQuery } from "@/lib/social/use-social-query";
import { playToggleHaptic } from "@/lib/ui/haptics";
import { showErrorToast, showToast } from "@/lib/ui/toast";
import { useDeviceReady } from "@/lib/use-device-ready";

import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { Exhibition, ExploreMuseum } from "./types";

/** Tells the person what saving earns them: the first reminder's date, or how to turn reminders on. */
async function confirmSave(exhibition: Exhibition) {
  const [next] = reminderTimes(exhibition, Date.now());
  if (!next) return;
  if (!(await getNotificationPreferences()).exhibitionReminders) return;
  const permission = await notificationPermission();
  // The offer's own page explains reminders before iOS asks.
  if (permission === "undetermined") {
    offerNotifications("exhibitionReminders");
    return;
  }
  if (permission === "denied") {
    showToast("Added to Want to see. Turn on notifications to get reminders.", {
      label: "Settings",
      onPress: () => void Linking.openSettings(),
    });
    return;
  }
  const when = next.kind === "opening" ? "when it opens" : "a week before it closes";
  showToast(`Added to Want to see. You’ll get a reminder ${reminderDay(next.at)}, ${when}.`);
}

type SavedList<T> = {
  saved: ReadonlySet<string>;
  ready: boolean;
  error?: Error;
  retry: () => void;
  toggle: (item: T) => void;
};

const toggled = <T extends string>(ids: T[], id: T, saved: boolean) => {
  const others = ids.filter((other) => other !== id);
  return saved ? [id, ...others] : others;
};

// Each item's newest tap, across every bookmark that shows the item.
const newestTaps = new Map<string, symbol>();

function startTap(id: string) {
  const tap = Symbol(id);
  newestTaps.set(id, tap);
  return () => newestTaps.get(id) === tap;
}

/** Retry replays the failed tap only while it is still the item's newest, so it never undoes a later choice. */
function updateFailed(cause: unknown, newest: () => boolean, retry: () => void) {
  if (!isNetworkError(cause)) reportError(cause, "explore.want_to_see");
  showErrorToast("Couldn’t update Want to see.", () => {
    if (newest()) retry();
  });
}

/** One Want to see list, kept with the account or, before sign-in, this iPhone's install. */
function useSavedList<T extends { id: string }>(
  query: typeof api.wantToSee.mine | typeof api.wantToSee.museums,
  save: (id: string, saved: boolean) => Promise<unknown>,
  onSaved?: (item: T) => Promise<void>,
): SavedList<T> {
  const deviceReady = useDeviceReady();
  // Collection sync publishes the account scope only after the guest claim completes.
  const scope = useServerScope();
  const mine = useSocialQuery(query, deviceReady && scope ? {} : "skip", "explore");
  const saved = useMemo(() => new Set<string>(mine.data), [mine.data]);

  const apply = async (item: T, on: boolean) => {
    const newest = startTap(item.id);
    try {
      await save(item.id, on);
    } catch (cause) {
      updateFailed(cause, newest, () => void apply(item, on));
      return;
    }
    if (on) await onSaved?.(item);
  };

  return {
    saved,
    ready: mine.data !== undefined,
    error: mine.error,
    retry: mine.refresh,
    toggle: (item) => {
      if (mine.data === undefined) return;
      const on = !saved.has(item.id);
      playToggleHaptic(on);
      void apply(item, on);
    },
  };
}

export function useWantToSee(): SavedList<Exhibition> {
  const set = useMutation(api.wantToSee.set).withOptimisticUpdate((store, { exhibitionId, saved }) => {
    const current = store.getQuery(api.wantToSee.mine, {});
    if (current) store.setQuery(api.wantToSee.mine, {}, toggled(current, exhibitionId, saved));
  });
  return useSavedList<Exhibition>(
    api.wantToSee.mine,
    (id, saved) => set({ exhibitionId: id as Id<"exhibitions">, saved }),
    (exhibition) =>
      confirmSave(exhibition).catch((cause: unknown) =>
        reportError(cause, "explore.want_to_see.confirm", { level: "warning" }),
      ),
  );
}

/** Museums have no reminders to confirm. */
export function useWantToSeeMuseums(): SavedList<ExploreMuseum> {
  const set = useMutation(api.wantToSee.setMuseum).withOptimisticUpdate((store, { museumId, saved }) => {
    const current = store.getQuery(api.wantToSee.museums, {});
    if (current) store.setQuery(api.wantToSee.museums, {}, toggled(current, museumId, saved));
  });
  return useSavedList(api.wantToSee.museums, (id, saved) => set({ museumId: id as Id<"museums">, saved }));
}
