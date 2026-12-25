import { useRef, useState } from "react";

import { reportError } from "@/lib/observability";
import { playToggleHaptic } from "@/lib/ui/haptics";
import { showErrorToast } from "@/lib/ui/toast";
import { socialErrorMessage } from "@/shared/social/errors";

/**
 * Like writes keyed by the liked item's ID. While an item's write is in flight, `target(id)` is the state it asked for
 * (overlay it with `withPendingLike`) and further taps on that item are ignored. A failed write offers Retry, which
 * sends the same target again: the failed write may have landed, so toggling the server value again could undo it.
 */
export function usePendingLikes<Id extends string>(write: (id: Id, liked: boolean) => Promise<unknown>) {
  // The ref turns away a second tap that arrives before the first one's render; the state copy is what renders.
  const writing = useRef(new Map<Id, boolean>());
  const [targets, setTargets] = useState<ReadonlyMap<Id, boolean>>(new Map());
  const settle = (id: Id) => {
    writing.current.delete(id);
    setTargets(new Map(writing.current));
  };
  const setLiked = (id: Id, liked: boolean) => {
    if (writing.current.has(id)) return;
    writing.current.set(id, liked);
    setTargets(new Map(writing.current));
    playToggleHaptic(liked);
    write(id, liked).then(
      () => settle(id),
      (cause: unknown) => {
        reportError(cause, "social.like");
        showErrorToast(socialErrorMessage(cause) ?? "Couldn’t update your like.", () => setLiked(id, liked));
        settle(id);
      },
    );
  };
  return { target: (id: Id) => targets.get(id), setLiked };
}
