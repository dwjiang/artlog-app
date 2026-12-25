import { useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Platform } from "react-native";

import { isArtworkInVisit } from "@/db/repos/artwork-album";
import type { CaptureCompletion } from "@/lib/capture/completion";
import { captureFileUri } from "@/lib/files/photos";
import { useMakeVisit } from "@/lib/journal/visitless-saves";
import { contributionErrorMessage, contributionMessage, type ContributeInput } from "@/lib/label/contribute";
import { shareSavedLabel, type ContributionAttempt } from "@/lib/label/share-saved-label";
import { reportError, addBreadcrumb } from "@/lib/observability";
import { sqliteOpenFailureStorage } from "@/lib/sqlite-open-failure-storage";
import { playSuccessHaptic } from "@/lib/ui/haptics";
import { showErrorToast, showToast } from "@/lib/ui/toast";
import { withEndVisitPrompt } from "@/lib/venue/end-visit-prompt";

import { saveErrorMessage, saveResult, type SaveResultInput, type SaveResultOutcome } from "./save";

export type SaveInput = Omit<SaveResultInput, "capture"> & {
  capture?: SaveResultInput["capture"];
};

type SaveState =
  | { status: "editing"; error?: string }
  | { status: "saving" }
  | { status: "saved"; savedId: string; completion: CaptureCompletion };

/**
 * A card's save state. A completed save returns to the camera, where a toast confirms it: View opens the artwork, or Add
 * to visit files a save that joined no visit. A capture missing from this phone or a failed write leaves the draft
 * editable with a message.
 */
export function useSaveResult() {
  const router = useRouter();
  const { make } = useMakeVisit();
  const [state, setState] = useState<SaveState>({ status: "editing" });
  // Mirrors `state.status` at once, so a tap before the next render cannot start a second save.
  const status = useRef<SaveState["status"]>("editing");
  const moveTo = (next: SaveState) => {
    status.current = next.status;
    setState(next);
  };
  const completion = state.status === "saved" ? state.completion : undefined;
  const retry = useRef<{ input: ContributeInput; savedLocalId: string } | undefined>(undefined);
  const sharingNow = useRef(false);

  useEffect(() => {
    if (!completion) return;
    // One action, because unsaved edits on a covered screen can refuse it: a `dismissAll` they refuse would leave the
    // `navigate` after it to open a second set of tabs.
    router.dismissTo("/(tabs)/(scan)/scan");
  }, [completion, router]);

  function confirmSave({ savedId, capture, visitOutcome, previewPath }: CaptureCompletion) {
    let inVisit = !!visitOutcome;
    try {
      inVisit ||= isArtworkInVisit(savedId);
    } catch (cause) {
      // The save itself succeeded; without the check the toast offers View, which works either way.
      reportError(cause, "result.visit_check");
      inVisit = true;
    }
    showToast(
      visitOutcome === "started" ? "Saved · visit started" : "Saved",
      inVisit
        ? { label: "View", onPress: () => router.navigate({ pathname: "/saved/[savedId]", params: { savedId } }) }
        : { label: "Add to visit", onPress: () => make([savedId], capture.venueId, capture) },
      previewPath ? captureFileUri(previewPath) : undefined,
    );
  }

  // The shared index answers after the save has returned to the camera, so its outcome replaces the save's toast there.
  async function trackContribution(attempt: Promise<ContributionAttempt>) {
    sharingNow.current = true;
    let error: string | undefined;
    try {
      const outcome = await attempt;
      if (outcome.result) showToast(contributionMessage(outcome.result));
      error = outcome.error;
    } catch (cause) {
      reportError(cause, "result.share");
      console.warn("Could not save the work to the shared index", cause);
      error = contributionErrorMessage(cause);
    } finally {
      sharingNow.current = false;
    }
    if (error) {
      showErrorToast(`${error}. Your artwork is saved to your collection.`, () => void retrySharing(), { quiet: true });
    }
  }

  async function retrySharing() {
    if (!retry.current || sharingNow.current) return;
    await trackContribution(shareSavedLabel(retry.current.input, retry.current.savedLocalId));
  }

  // A card saves once: a running or completed save turns further saves away.
  const save = async ({ capture, ...input }: SaveInput): Promise<void> => {
    if (status.current !== "editing") return;
    if (!capture) {
      moveTo({ status: "editing", error: "Your photo of this scan isn’t on this phone, so it can’t be saved." });
      return;
    }
    moveTo({ status: "saving" });
    let saved: SaveResultOutcome | undefined;
    try {
      saved = await withEndVisitPrompt((withoutVisit) => saveResult({ ...input, capture }, { withoutVisit }));
    } catch (cause) {
      const freeStorage = saveFailureStorage(cause);
      if (freeStorage) reportError(cause, "result.save", { data: { freeStorage } });
      else reportError(cause, "result.save");
      console.warn("Could not save the work", cause);
      moveTo({ status: "editing", error: saveErrorMessage(cause) });
      return;
    }
    if (!saved) {
      moveTo({ status: "editing" });
      return;
    }
    const { localId, completion, contribution } = saved;
    addBreadcrumb("result.saved", { hasContribution: !!contribution });
    moveTo({ status: "saved", savedId: localId, completion });
    confirmSave(completion);
    if (contribution && input.contribution) {
      retry.current = { input: input.contribution, savedLocalId: localId };
      void trackContribution(contribution);
    }
    playSuccessHaptic();
  };

  return {
    saving: state.status === "saving",
    savedId: state.status === "saved" ? state.savedId : undefined,
    completion,
    error: state.status === "editing" ? state.error : undefined,
    save,
  };
}

function saveFailureStorage(error: unknown): string | undefined {
  try {
    if (Platform.OS === "ios") return sqliteOpenFailureStorage(error);
  } catch {
    // A diagnostic must not interfere with reporting the original save failure.
  }
}
