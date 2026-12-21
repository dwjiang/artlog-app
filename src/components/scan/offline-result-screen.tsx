import { useRouter } from "expo-router";
import { useState } from "react";

import { GalleryButton } from "@/components/collection/gallery-button";
import { ThemedView } from "@/components/themed-view";
import { Gallery } from "@/constants/theme";
import type { PendingScan } from "@/db/schema";
import { confirmDiscardEdits } from "@/hooks/use-discard-edits-guard";
import { captureFileUri, scanDisplayPath } from "@/lib/files/photos";
import { useSheetMatchPreview } from "@/lib/result/match-preview";
import { draftFromCandidate } from "@/lib/result/snapshot";
import { selectResultCandidates, type ResultCandidate, type ResultViewState } from "@/lib/result/state";
import { useSaveResult } from "@/lib/result/use-save-result";
import type { OfflineResult } from "@/shared/offline/types";
import type { WallFrame } from "@/shared/wall/frames";

import { CaptureContextButton } from "./capture-context-button";
import { CardHeader, CardStatus } from "./result/card-header";
import { NotRightSheet } from "./result/not-right-sheet";
import { ResultCard } from "./result/result-card";
import { ScanCropEditor } from "./scan-crop-editor";
import { useAdjustCrop } from "./use-adjust-crop";
import { useCardEdits } from "./use-card-edits";

type Card = { kind: "match" } | { kind: "picked"; candidate: ResultCandidate } | { kind: "manual" };

export function OfflineResultScreen({
  capture,
  frame,
  result,
  onViewResult,
}: {
  capture: PendingScan;
  frame: WallFrame | undefined;
  result: OfflineResult;
  onViewResult?: () => void;
}) {
  const router = useRouter();
  const [card, setCard] = useState<Card>({ kind: "match" });
  const manual = card.kind === "manual";
  const chosen = card.kind === "picked" ? card.candidate : undefined;
  const [notRight, setNotRight] = useState(false);
  const saved = useSaveResult();
  const cropUri = captureFileUri(scanDisplayPath(capture.cropPath));
  const openMatch = useSheetMatchPreview({
    photo: () => cropUri,
    onChoose: (candidate) => {
      setCard({ kind: "picked", candidate });
      setNotRight(false);
    },
    reopenSheet: () => setNotRight(true),
  });
  const view: ResultViewState = manual
    ? { kind: "unidentified", editable: true, runnerUps: [] }
    : {
        kind: chosen ? "soft" : "confident",
        ...selectResultCandidates(result, chosen?.objectId),
        ...(chosen ? { picked: true } : {}),
        docent: chosen ? undefined : result.docent,
        factSheet: chosen ? undefined : result.factSheet,
        editable: true,
      };
  const cardKey = `${manual}:${view.primary?.objectId}`;
  const edits = useCardEdits(cardKey);
  const { hasEdits } = edits;
  const { editingCrop, adjustCrop, cancelCrop } = useAdjustCrop(edits);
  const onLabel = () => {
    setNotRight(false);
    router.push({
      pathname: "/label/[scanId]",
      params: { scanId: `local-${capture.localId}` },
    });
  };
  // The queue identified this capture after the local match; the server's card may name a different work.
  const viewResult =
    onViewResult
    && (() => {
      if (hasEdits && !saved.savedId) {
        confirmDiscardEdits(
          onViewResult,
          "Save your entry first to keep these details, or discard them to view the online result.",
        );
      } else {
        onViewResult();
      }
    });
  if (editingCrop) {
    return <ScanCropEditor capture={capture} onCancel={cancelCrop} />;
  }
  return (
    <ThemedView style={{ flex: 1, backgroundColor: Gallery.groupedBackground }}>
      <ResultCard
        key={cardKey}
        manual={manual}
        view={view}
        saving={saved.saving}
        savedId={saved.savedId}
        saveError={saved.error}
        captureInput={{ capture, view }}
        header={<CardHeader frame={frame} cropUri={cropUri} artworkTitle={view.primary?.title} />}
        status={
          <CardStatus
            kind={view.kind}
            probability={view.primary?.probability}
            picked={view.picked}
            onNotRight={!saved.saving && !saved.savedId && view.primary ? () => setNotRight(true) : undefined}
          />
        }
        context={
          viewResult && (
            <GalleryButton
              label="View the online result"
              icon="antenna.radiowaves.left.and.right"
              onPress={viewResult}
              disabled={saved.saving}
            />
          )
        }
        visit={!saved.savedId && <CaptureContextButton capture={capture} disabled={saved.saving} variant="row" />}
        onLabel={onLabel}
        onOpenMatch={openMatch}
        onDraftChange={edits.onDraftChange}
        onAdjustCrop={!saved.saving && !saved.savedId ? adjustCrop : undefined}
        photoOnlyIfUnedited={manual}
        onSave={(draft) => {
          void saved.save({ capture, view, draft });
        }}
        onSavePhoto={() => {
          void saved.save({ capture, draft: draftFromCandidate() });
        }}
        onViewSaved={() =>
          router.push({
            pathname: "/saved/[savedId]",
            params: { savedId: saved.savedId ?? "" },
          })
        }
      />
      <NotRightSheet
        open={notRight}
        onDismiss={() => setNotRight(false)}
        runnerUps={view.runnerUps}
        onOpen={(candidate) => {
          setNotRight(false);
          openMatch(candidate, { inSheet: true });
        }}
        onLabel={onLabel}
        onManual={() => {
          setCard({ kind: "manual" });
          setNotRight(false);
        }}
        onSavePhoto={() => {
          setNotRight(false);
          void saved.save({ capture, draft: draftFromCandidate() });
        }}
      />
    </ThemedView>
  );
}
