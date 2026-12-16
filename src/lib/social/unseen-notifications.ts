import type { FunctionReturnType } from "convex/server";
import { setBadgeCountAsync } from "expo-notifications";
import { createContext, useEffect } from "react";

import { reportError } from "@/lib/observability";
import { BADGE_SCAN, groupNotifications } from "@/shared/social/notifications";

import { api } from "../../../convex/_generated/api";
import { CURSOR_PAGE_SIZE } from "./cursor-pages";
import { useCursorPages } from "./use-social-query";
import { useSocialSession } from "./use-social-session";

type UnseenPage = FunctionReturnType<typeof api.notifications.unseen>;
const unseenPage = (result: UnseenPage) => result;
const notificationId = (item: UnseenPage["page"][number]) => item.id;
const BADGE_CAP = 99;
// The pages a push badge reads, so the app counts the same rows and keeps that many live pages at most.
const BADGE_PAGES = BADGE_SCAN / CURSOR_PAGE_SIZE;

/** The unseen notification count from `useWatchUnseenNotifications`, provided by the tabs layout. */
export const UnseenNotificationCount = createContext(0);

/**
 * Counts unseen grouped notifications up to the badge cap, among the rows a push badge counts, and keeps the app icon
 * badge in step. Call it once, in the tabs layout, and read the count elsewhere through `UnseenNotificationCount`.
 */
export function useWatchUnseenNotifications() {
  const session = useSocialSession();
  const { items, loading, error, canLoadMore, validLength, loadMore } = useCursorPages(
    api.notifications.unseen,
    session.status === "ready" ? {} : "skip",
    session.key,
    unseenPage,
    notificationId,
  );
  const unseen = groupNotifications(items).length;
  const paging = unseen <= BADGE_CAP && canLoadMore && validLength < BADGE_PAGES;
  useEffect(() => {
    if (paging) loadMore();
  }, [paging, loadMore]);
  // Undefined while the count is unknown: a launch, an offline spell or a session change keeps the badge pushes set.
  const counted =
    session.status === "ready"
      ? loading || error || paging
        ? undefined
        : unseen
      : session.status === "signed-out" || session.status === "profile-required"
        ? 0
        : undefined;
  // Pushes set the icon badge to the server's unseen count; while Artlog runs, the badge follows this count.
  useEffect(() => {
    if (counted === undefined) return;
    setBadgeCountAsync(counted).catch((cause: unknown) =>
      reportError(cause, "notifications.badge", { level: "warning" }),
    );
  }, [counted]);
  return unseen;
}

/** The text of a count badge, which is absent at zero. */
export function countBadge(count: number) {
  if (count <= 0) return undefined;
  return count > BADGE_CAP ? `${BADGE_CAP}+` : String(count);
}
