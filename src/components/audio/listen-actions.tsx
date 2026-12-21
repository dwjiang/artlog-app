import { StyleSheet, View, useWindowDimensions } from "react-native";

import { LoadingRing } from "@/components/loading-ring";
import { MotionPressable } from "@/components/motion-pressable";
import { ThemedText } from "@/components/themed-text";
import { Gallery, Radius, Spacing } from "@/constants/theme";
import { durationLabel, reachedEnd, trackKey, researchKey, type ListeningWork } from "@/lib/audio/narration";
import { preparationLabel } from "@/lib/audio/narration-preparation";
import { useCachedNarrationDuration } from "@/lib/audio/use-cached-narration-duration";
import { useListening } from "@/lib/audio/use-listening";
import { playLightHaptic } from "@/lib/ui/haptics";
import { useArtworkEnrichment } from "@/lib/use-artwork-enrichment";

import type { Id } from "../../../convex/_generated/dataModel";
import { AudioIcon, AudioIconButton } from "./audio-icon";
import { openPlayer } from "./mini-player";

export function ListenActions({
  artworkId,
  title,
  artist,
  date,
  imageUri,
  savedId,
  scanId,
}: {
  artworkId: Id<"artworks">;
  title: string;
  artist: string;
  date?: string | null;
  imageUri?: string;
  savedId?: string;
  scanId?: string;
}) {
  const { width, fontScale } = useWindowDimensions();
  const enrichment = useArtworkEnrichment(artworkId);
  const data = enrichment instanceof Error ? undefined : enrichment;
  const audio = useListening();
  const cachedDuration = useCachedNarrationDuration(data?.narrationRenderId);
  // Nearly every catalogue work has a guide, so the row holds its place, disabled, while that is checked instead of
  // arriving later and pushing the page down.
  const pending = enrichment === undefined;
  if (!pending && !data?.narrationAvailable) return null;
  const work: ListeningWork = {
    artworkId,
    title,
    artist,
    date: date || undefined,
    imageUri: imageUri ?? data?.thumbnailUrl,
    savedId,
    scanId,
    facts: data?.narrationFacts ?? [],
    researchUpdatedAt: data?.narrationResearchUpdatedAt,
    opening: data?.narrationOpening ?? "",
    renderId: data?.narrationRenderId,
  };
  const track = { work };
  // A play pressed before the work had research is still this guide once that research lands.
  const same =
    !!audio.current
    && trackKey(audio.current) === trackKey(track)
    && (researchKey(audio.current) === researchKey(track) || audio.current.work.facts.length === 0);
  const another = !!scanId && !!audio.current && audio.current.work.artworkId !== artworkId;
  const queued = audio.queue.some((item) => item.work.artworkId === artworkId);
  const savedProgress = audio.controller.progressFor(track);
  const progress = same ? { position: audio.position, duration: audio.duration } : savedProgress;
  // A guide paused while still streaming has no length yet, so it resumes without a remaining time.
  const remaining = progress?.duration ? Math.max(0, progress.duration - progress.position) : undefined;
  const resume = !!progress && progress.position > 0 && !reachedEnd(progress);
  const preparing = same && audio.phase === "loading";
  const duration = durationLabel(
    resume ? remaining : same && audio.duration ? audio.duration : savedProgress?.duration || cachedDuration,
  );
  const actionLabel = preparing
    ? preparationLabel(audio.preparationStage)
    : same && audio.phase === "error"
      ? "Retry audio guide"
      : same && audio.playing
        ? "Now playing"
        : resume
          ? "Resume audio guide"
          : "Play audio guide";
  const label = another ? (queued ? "Added to queue" : "Add to queue") : actionLabel;
  const inPlayer = audio.current?.work.artworkId === artworkId;
  const queuedHere = queued || inPlayer;
  const stacked = fontScale > 1.4;
  const showWave = width >= 390 && fontScale <= 1 && !duration && !preparing && !resume;
  const detail = preparing
    ? "Tap to view progress"
    : `${duration ? `${duration}${resume ? " left" : ""} · ` : ""}AI-generated voice`;
  function listen() {
    if (!same) void audio.controller.play(track);
    else if (!preparing && !audio.playing) audio.controller.toggle();
    openPlayer();
  }
  function enqueue() {
    playLightHaptic();
    if (!audio.current) void audio.controller.play(track, false, true);
    else audio.controller.enqueue(track);
  }
  return (
    <View style={styles.row}>
      <MotionPressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityValue={{ text: detail }}
        accessibilityHint={another ? "Keeps the current audio guide playing." : "Opens the audio guide player."}
        accessibilityState={{
          busy: preparing || pending,
          disabled: pending || (another && queued),
        }}
        disabled={pending || (another && queued)}
        onPress={another ? enqueue : listen}
        style={[styles.listen, stacked && styles.stacked]}
      >
        <View style={[styles.play, pending && styles.pending]}>
          {preparing ? (
            <LoadingRing color={Gallery.accent} size={24} accessible={false} />
          ) : (
            <AudioIcon
              name={
                another
                  ? queued
                    ? "checkmark"
                    : "text.badge.plus"
                  : same && audio.phase === "error"
                    ? "arrow.clockwise"
                    : same && audio.playing
                      ? "waveform"
                      : "play.fill"
              }
              size={22}
              color={Gallery.accent}
              popOn={another && queued}
            />
          )}
        </View>
        <View style={stacked ? styles.stackedCopy : styles.copy}>
          <ThemedText variant="button" style={styles.label}>
            {label}
          </ThemedText>
          <ThemedText variant="metadata" style={styles.caption}>
            {detail}
          </ThemedText>
        </View>
        {showWave && (
          <View accessibilityElementsHidden style={styles.wave}>
            {[6, 13, 20, 12, 28, 22, 12, 18, 8, 16, 25, 15, 9].map((height, index) => (
              <View key={index} style={[styles.bar, { height }]} />
            ))}
          </View>
        )}
      </MotionPressable>
      {!preparing && (
        <AudioIconButton
          name={another ? "play.fill" : queuedHere ? "checkmark" : "text.badge.plus"}
          label={another ? "Listen now" : inPlayer ? "Already in player" : queued ? "Added to queue" : "Add to queue"}
          color={Gallery.surface}
          size={20}
          popOn={!another && queuedHere}
          disabled={pending || (!another && queuedHere)}
          onPress={another ? listen : enqueue}
          style={[styles.queue, stacked && styles.stackedQueue]}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.two,
    padding: Spacing.two,
    marginTop: 10,
    marginHorizontal: -Spacing.one,
    marginBottom: -Spacing.one,
    backgroundColor: Gallery.accent,
    borderRadius: 19,
  },
  listen: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    minHeight: 46,
  },
  play: {
    width: 46,
    height: 46,
    borderRadius: Radius.full,
    backgroundColor: Gallery.surface,
    alignItems: "center",
    justifyContent: "center",
  },
  pending: { opacity: 0.5 },
  copy: { flex: 1, gap: Spacing.half },
  label: { color: Gallery.surface, fontSize: 15, lineHeight: 20 },
  caption: { color: Gallery.surface, lineHeight: 16 },
  wave: { flexDirection: "row", gap: 2, alignItems: "center", opacity: 0.5 },
  bar: { width: 3, borderRadius: 2, backgroundColor: Gallery.surface },
  queue: { backgroundColor: "#FFFFFF20", borderRadius: Radius.full },
  stacked: { flexDirection: "column", alignItems: "flex-start" },
  stackedCopy: { paddingHorizontal: Spacing.two, paddingBottom: Spacing.two, gap: Spacing.one },
  stackedQueue: { position: "absolute", right: Spacing.two, top: Spacing.two },
});
