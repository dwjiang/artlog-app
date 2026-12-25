import { Fragment, useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import { GalleryButton } from "@/components/collection/gallery-button";
import { ParagraphSkeleton } from "@/components/loading-skeleton";
import { ReportableHeading } from "@/components/reportable-heading";
import { ThemedText } from "@/components/themed-text";
import { GroupedPanel, Spacing } from "@/constants/theme";
import { useScreenActive } from "@/hooks/use-screen-active";
import { isNetworkError } from "@/lib/network-error";
import { reportError } from "@/lib/observability";
import type { ContentReportTarget } from "@/lib/social/report";
import { showErrorToast } from "@/lib/ui/toast";

import type { DocentSentence, DocentStatus, FactChip } from "../../../../convex/lib/validators";
import { type NumberedSource, SourceList, SourceNumber } from "./source-list";

/** How long the card waits on a run before treating it as stalled and offering a retry. */
export const DOCENT_WAIT_MS = 60_000;
export const DOCENT_FAILED = "Couldn’t load background information.";
export const DOCENT_RETRY = "Try again";

export type DocentSectionProps = {
  docent?: DocentSentence[];
  factSheet?: FactChip[];
  /** Rendered above the prose only when the section shows anything. */
  title?: string;
  /** The backend's progress on this artwork's sentences; omitted where nothing is being written. */
  status?: DocentStatus;
  onRetry?: () => Promise<unknown>;
  /** The backend ends a stale run itself, so `writing` holds for as long as it says instead of timing out. */
  waitWhileWriting?: boolean;
  /** What VoiceOver reads while the sentences are being written. */
  writingLabel?: string;
  /** Offered at the end of the title while there are sentences to report. */
  report?: ContentReportTarget;
};

// Numbers each cited page once, in order of first citation, and marks only the last sentence of
// each run that rests on the same pages, so a single-source paragraph carries one marker.
export function citeDocent(docent: DocentSentence[], factSheet: FactChip[] = []) {
  const facts = new Map(factSheet.map((fact) => [fact.id, fact]));
  const sources: NumberedSource[] = [];
  const cited = docent.map(({ sentence, factIds }) => {
    const numbers = new Set<number>();
    for (const factId of factIds) {
      const fact = facts.get(factId);
      if (!fact) continue;
      let source = sources.find(({ url }) => url === fact.sourceUrl);
      if (!source) {
        source = {
          number: sources.length + 1,
          label: fact.sourceLabel,
          url: fact.sourceUrl,
        };
        sources.push(source);
      }
      numbers.add(source.number);
    }
    return { sentence, numbers: [...numbers].sort((a, b) => a - b) };
  });
  const sentences = cited.map(({ sentence, numbers }, index) => ({
    sentence,
    markers: numbers.join() === cited[index + 1]?.numbers.join() ? [] : numbers,
  }));
  return { sentences, sources };
}

/** Cited docent prose: one paragraph with numbered markers, then the numbered sources. */
export function DocentSection({
  docent,
  factSheet,
  title,
  status,
  onRetry,
  waitWhileWriting,
  writingLabel,
  report,
}: DocentSectionProps) {
  // A retry restarts the wait and remounts the failed state, so each attempt gets its own toast.
  const [attempt, setAttempt] = useState(0);
  const [stalled, setStalled] = useState(false);
  const writing = status === "writing";
  // A stall belongs to one writing period; prose or a settled run ends it, so a later run waits afresh.
  if (stalled && !writing) setStalled(false);
  useEffect(() => {
    if (!writing || waitWhileWriting) return;
    const timer = setTimeout(() => setStalled(true), DOCENT_WAIT_MS);
    return () => clearTimeout(timer);
  }, [writing, waitWhileWriting, attempt]);
  const retry =
    onRetry
    && (async () => {
      await onRetry();
      setStalled(false);
      setAttempt((current) => current + 1);
    });
  if (!docent?.length && !title && !writing && status !== "failed") return null;
  return (
    <View style={[styles.section, title && GroupedPanel]}>
      {title ? (
        <ReportableHeading report={docent?.length ? report : undefined}>
          <ThemedText variant="section" accessibilityRole="header">
            {title}
          </ThemedText>
        </ReportableHeading>
      ) : null}
      {docent?.length ? (
        <CitedParagraph {...citeDocent(docent, factSheet)} />
      ) : status === "failed" || (writing && stalled) ? (
        // One instance for a stall and the server's later failure, so the toast shows once.
        <DocentFailed key={attempt} onRetry={retry} />
      ) : writing ? (
        <ParagraphSkeleton label={writingLabel} />
      ) : (
        <ThemedText themeColor="textSecondary">Background information isn’t available for this work.</ThemedText>
      )}
    </View>
  );
}

function DocentFailed({ onRetry }: { onRetry?: () => Promise<void> }) {
  const active = useScreenActive();
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState<string>();
  const announced = useRef(false);

  async function retry() {
    if (!onRetry) return;
    setRetrying(true);
    setError(undefined);
    try {
      await onRetry();
    } catch (cause) {
      if (!isNetworkError(cause)) reportError(cause, "result.retry_docent");
      setError("Couldn’t reach Artlog. Check your connection and try again.");
      setRetrying(false);
    }
  }

  // One toast per failure, held until the card is on screen so it never lands on another screen.
  useEffect(() => {
    if (!active || announced.current) return;
    announced.current = true;
    showErrorToast(DOCENT_FAILED, onRetry && (() => void retry()), { quiet: true });
  });

  return (
    <View style={styles.failed}>
      <ThemedText themeColor="textSecondary">Couldn’t load background information for this work.</ThemedText>
      {onRetry && (
        <GalleryButton
          label={DOCENT_RETRY}
          icon="arrow.clockwise"
          busy={retrying}
          busyLabel="Trying again…"
          disabled={retrying}
          onPress={() => void retry()}
        />
      )}
      {error && (
        <ThemedText themeColor="error" accessibilityRole="alert">
          {error}
        </ThemedText>
      )}
    </View>
  );
}

function CitedParagraph({ sentences, sources }: ReturnType<typeof citeDocent>) {
  return (
    <View style={styles.prose}>
      <ThemedText
        accessibilityLabel={sentences.map(({ sentence, markers }) => citedLabel(sentence, markers, sources)).join(" ")}
      >
        {sentences.map(({ sentence, markers }, index) => (
          <Fragment key={index}>
            {index > 0 && " "}
            <ThemedText>{sentence}</ThemedText>
            <SourceMarkers markers={markers} />
          </Fragment>
        ))}
      </ThemedText>
      <SourceList sources={sources} />
    </View>
  );
}

/** A cited sentence as VoiceOver reads it: the sentence, then the names of the pages its markers number. */
export function citedLabel(sentence: string, markers: number[], sources: NumberedSource[]) {
  if (markers.length === 0) return sentence;
  const labels = markers.map((number) => sources[number - 1].label);
  return `${sentence} ${markers.length > 1 ? "Sources" : "Source"}: ${labels.join(", ")}.`;
}

/** Inline source numbers after a sentence; its label speaks the source names, so VoiceOver skips the digits. */
export function SourceMarkers({ markers }: { markers: number[] }) {
  return markers.map((number) => (
    <View key={number} style={styles.marker} accessibilityElementsHidden>
      <SourceNumber number={number} />
    </View>
  ));
}

const styles = StyleSheet.create({
  section: { gap: Spacing.compact },
  prose: { gap: Spacing.two },
  failed: { gap: Spacing.one, alignItems: "flex-start" },
  marker: { paddingLeft: Spacing.one },
});
