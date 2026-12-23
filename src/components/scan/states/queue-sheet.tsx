import { useRouter } from "expo-router";
import { useRef, useState } from "react";
import { Alert, StyleSheet, View } from "react-native";

import { GalleryButton } from "@/components/collection/gallery-button";
import { EmptyState } from "@/components/empty-state";
import { EmptyScans } from "@/components/empty-state-art";
import { ListSkeleton } from "@/components/loading-skeleton";
import { SafeAreaScrollView } from "@/components/safe-area-scroll";
import { CloseButton } from "@/components/sheet-controls";
import { ThemedText } from "@/components/themed-text";
import { Colors, Gallery, GroupedPanel, PanelLayout, Spacing } from "@/constants/theme";
import type { RecentScan } from "@/db/repos/pending-scans";
import { useFittedFormSheetStyle } from "@/hooks/use-fitted-sheet";
import { useLocalOwner } from "@/lib/account/owner-store";
import { discardCapture } from "@/lib/capture/discard-capture";
import { reportError } from "@/lib/observability";
import { retryPendingScan } from "@/lib/queue/queue";
import { useQueue } from "@/lib/queue/use-queue";

import { QueueRow, queueResultHref } from "./queue-row";

export const QUEUE_FOOTER = "Waiting scans continue when you’re back online.";

type RowOperation = "retrying" | "discarding";

export function QueueSheet() {
  const owner = useLocalOwner();
  return <QueueContent key={owner} />;
}

function QueueContent() {
  const owner = useLocalOwner();
  const router = useRouter();
  const sheetStyle = useFittedFormSheetStyle();
  const { items, loading, error } = useQueue();
  // The ref turns a second tap away before the next render; the state renders the same map.
  const operations = useRef(new Map<string, RowOperation>());
  const [rowOperations, setRowOperations] = useState<ReadonlyMap<string, RowOperation>>(new Map());
  const [retryError, setRetryError] = useState<string>();
  const [discardError, setDiscardError] = useState<string>();

  const startOperation = (localId: string, operation: RowOperation): boolean => {
    if (operations.current.has(localId)) return false;
    operations.current.set(localId, operation);
    setRowOperations(new Map(operations.current));
    return true;
  };
  const endOperation = (localId: string) => {
    operations.current.delete(localId);
    setRowOperations(new Map(operations.current));
  };

  const discard = (item: RecentScan) => {
    Alert.alert("Discard this scan?", "Its unsaved photos will be removed from this device.", [
      { text: "Keep Scan", style: "cancel" },
      {
        text: "Discard Scan",
        style: "destructive",
        onPress: () => {
          if (!startOperation(item.localId, "discarding")) return;
          setDiscardError(undefined);
          void discardCapture(item.localId, owner)
            .catch((error: unknown) => {
              reportError(error, "queue.discard");
              setDiscardError("Couldn’t finish removing this scan. Try again.");
            })
            .finally(() => endOperation(item.localId));
        },
      },
    ]);
  };

  function open(item: RecentScan) {
    router.dismiss();
    router.push(queueResultHref(item));
  }

  const retry = (item: RecentScan) => {
    if (!startOperation(item.localId, "retrying")) return;
    setRetryError(undefined);
    void retryPendingScan(item.localId)
      .catch((error: unknown) => {
        reportError(error, "queue.retry");
        setRetryError("Couldn’t retry this scan. Your photo is still here. Tap retry again.");
      })
      .finally(() => endOperation(item.localId));
  };

  // The scroll view stays the root: react-native-screens sizes a form sheet's first-child scroll view to the sheet.
  return (
    <SafeAreaScrollView
      style={[styles.container, sheetStyle]}
      bounces={false}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.content}
    >
      <View style={styles.header}>
        <ThemedText variant="section" accessibilityRole="header" style={styles.title}>
          Recent Scans
        </ThemedText>
        <CloseButton onPress={() => router.dismiss()} />
      </View>
      {loading && !error && items.length === 0 && <ListSkeleton label="Loading scans…" rows={3} />}
      {error && (
        <>
          <ThemedText themeColor="error" accessibilityRole="alert">
            Couldn’t load recent scans. Close this sheet and reopen it to try again.
          </ThemedText>
        </>
      )}
      {!loading && !error && items.length === 0 && (
        <EmptyState
          inset={false}
          title="No recent scans."
          detail="Scans you haven’t saved yet appear here."
          visual={<EmptyScans />}
        >
          <GalleryButton
            label="Scan artwork"
            variant="filled"
            fullWidth
            onPress={() => {
              router.dismiss();
              router.navigate("/(tabs)/(scan)/scan");
            }}
          />
        </EmptyState>
      )}
      {items.length > 0 && (
        <View style={styles.group}>
          {items.map((item, index) => (
            <View key={item.localId} style={index > 0 && styles.divider}>
              <QueueRow
                item={item}
                onOpen={open}
                onRetry={retry}
                onDiscard={discard}
                retrying={rowOperations.get(item.localId) === "retrying"}
                discarding={rowOperations.get(item.localId) === "discarding"}
              />
            </View>
          ))}
        </View>
      )}
      {retryError && (
        <ThemedText themeColor="error" accessibilityRole="alert">
          {retryError}
        </ThemedText>
      )}
      {discardError && (
        <ThemedText themeColor="error" accessibilityRole="alert">
          {discardError}
        </ThemedText>
      )}
      {items.length > 0 && (
        <ThemedText type="small" themeColor="textSecondary">
          Photos stay on this iPhone. {items.some((item) => item.status === "queued") ? QUEUE_FOOTER : null}
        </ThemedText>
      )}
      {items.length > 0 && (
        <GalleryButton
          label="Keep scanning"
          variant="filled"
          fullWidth
          onPress={() => {
            router.dismiss();
            router.navigate("/(tabs)/(scan)/scan");
          }}
        />
      )}
    </SafeAreaScrollView>
  );
}

const styles = StyleSheet.create({
  container: { backgroundColor: Colors.light.background },
  content: { ...PanelLayout, paddingBottom: Spacing.content, paddingTop: Spacing.four },
  group: { ...GroupedPanel, paddingVertical: Spacing.one, paddingRight: Spacing.two },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: Gallery.separator },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: Spacing.two,
  },
  title: { flex: 1 },
});
