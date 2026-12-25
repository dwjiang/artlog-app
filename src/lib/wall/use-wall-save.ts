import { useEffect, useRef } from "react";

import { captureOwner } from "@/lib/account/owner-store";
import { failureDetails } from "@/lib/failure-step";
import { convexErrorCode } from "@/lib/network-error";
import { reportError } from "@/lib/observability";
import { showErrorToast } from "@/lib/ui/toast";

import type { useCollectionWall } from "./use-collection-wall";
import { wallSaveError } from "./wall-save-error";

/**
 * Saves the wall's draft. A failure shows on the screen, which keeps the draft to retry. The save can outlive the screen
 * or a session restart, which drops the draft, so from then on a failure shows in a toast.
 */
export function useWallSave({
  repository,
  setError,
}: Pick<ReturnType<typeof useCollectionWall>, "repository" | "setError">) {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const save = async () => {
    const session = captureOwner();
    setError(undefined);
    try {
      await repository.publishLayout();
    } catch (cause) {
      reportError(cause, "wall.layout.publish", { data: failureDetails(cause) });
      if (mounted.current && session.isCurrent()) {
        setError(wallSaveError(cause, "Your wall change was not saved. Tap Retry to save these changes."));
        return;
      }
      if (!session.isOwnerCurrent()) return;
      // A restarted session drops the draft, and retrying a conflict would replace the newer wall, which this toast
      // cannot explain.
      const canRetry = !!repository.getSnapshot().layoutDraft && convexErrorCode(cause) !== "conflict";
      showErrorToast(
        "Couldn’t save your wall change.",
        canRetry
          ? () => {
              if (session.isOwnerCurrent()) void save();
            }
          : undefined,
      );
    }
  };
  return save;
}
