import { useMutation, useQueries, type RequestForQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { AppState } from "react-native";

import { useReportError } from "@/hooks/use-report-error";
import { isNetworkError } from "@/lib/network-error";
import { reportError } from "@/lib/observability";
import { useDeviceStatus } from "@/lib/use-device-ready";

import { api } from "../../../convex/_generated/api";
import { useVenue } from "./use-venue";

type MuseumPhotoResult = FunctionReturnType<typeof api.museumPhotos.forVenue>;
export type MuseumPhoto = NonNullable<MuseumPhotoResult["photo"]>;

/** "Jane Doe · CC BY-SA 4.0": the credit the photo's licence asks for, empty when it asks for none. */
export const photoCredit = (photo: MuseumPhoto) => [photo.author, photo.license].filter(Boolean).join(" · ");

// Finished lookups by museum, kept for the app session: they almost never change, and a live query would be sent again
// on every reconnect.
const finished = new Map<string, MuseumPhotoResult>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function keep(venueId: string, result: MuseumPhotoResult) {
  if (finished.has(venueId)) return;
  finished.set(venueId, result);
  for (const listener of listeners) listener();
}

/** Lets each test start as a fresh app launch does. */
export function forgetMuseumPhotos() {
  finished.clear();
}

/**
 * The museum's Commons photo. The first person to see a museum asks the backend to look its photo up. `settled` is
 * false only while the device check or the backend's first answer loads; an unfinished lookup, a failed read or a failed
 * device check settles without a photo.
 */
export function useMuseumPhoto(venueId: string | undefined): { photo?: MuseumPhoto; settled: boolean } {
  const { status } = useDeviceStatus();
  const kept = useSyncExternalStore(subscribe, () => (venueId ? finished.get(venueId) : undefined));
  const queries = useMemo(
    (): RequestForQueries =>
      status === "ready" && venueId && !kept ? { photo: { query: api.museumPhotos.forVenue, args: { venueId } } } : {},
    [status, venueId, kept],
  );
  const { photo: result }: { photo?: MuseumPhotoResult | Error } = useQueries(queries);
  const loaded = kept ?? (result instanceof Error ? undefined : result);
  const request = useMutation(api.museumPhotos.request);
  const unchecked = !!loaded && !loaded.checked;
  useReportError(result instanceof Error ? result : undefined, "venue.photo.load");
  useEffect(() => {
    if (venueId && loaded?.checked) keep(venueId, loaded);
  }, [venueId, loaded]);
  useEffect(() => {
    if (!unchecked || !venueId) return;
    const requestPhoto = () => {
      void request({ venueId }).catch((cause) => {
        if (!isNetworkError(cause)) reportError(cause, "venue.photo.request");
      });
    };
    requestPhoto();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") requestPhoto();
    });
    return () => subscription.remove();
  }, [unchecked, venueId, request]);
  return {
    photo: loaded?.photo ?? undefined,
    settled: !venueId || status === "failed" || (kept ?? result) !== undefined,
  };
}

/**
 * The Commons photo of the open visit's museum, or of the museum the phone is at before a visit starts. Undefined
 * while loading, offline or when there is none.
 */
export function useCurrentMuseumPhoto(): MuseumPhoto | undefined {
  const { visit, ready } = useVenue();
  return useMuseumPhoto(visit?.venueId ?? (ready?.kind === "here" ? ready.venue.venueId : undefined)).photo;
}
