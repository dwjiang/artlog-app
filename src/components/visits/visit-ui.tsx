import { Image } from "expo-image";
import type { ReactNode, Ref } from "react";
import {
  type ScrollViewInstance,
  type ScrollViewProps,
  StyleSheet,
  TextInput,
  type TextInputProps,
  View,
} from "react-native";

import { GalleryButton } from "@/components/collection/gallery-button";
import { SavedWorkImage } from "@/components/collection/saved-work-image";
import { LoadingRing } from "@/components/loading-ring";
import { ListSkeleton, VisitSkeleton } from "@/components/loading-skeleton";
import { SafeAreaScrollView } from "@/components/safe-area-scroll";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, GroupedPanel, PanelLayout, Spacing, Typography } from "@/constants/theme";
import type { SavedWork } from "@/db/schema";
import { cropSyncing } from "@/lib/account/photo-sync";

export function VisitMessage({
  children,
  loading,
  skeleton,
  action,
  onAction,
}: {
  children: ReactNode;
  loading?: boolean;
  skeleton?: "list" | "visit";
  action?: string;
  onAction?: () => void;
}) {
  if (loading && skeleton) {
    return skeleton === "visit" ? (
      <VisitSkeleton label={typeof children === "string" ? children : "Loading visit…"} />
    ) : (
      <ListSkeleton label={typeof children === "string" ? children : "Loading visits…"} rows={3} />
    );
  }
  return (
    <View style={visitStyles.section}>
      {loading && (
        <LoadingRing
          accessibilityLabel={typeof children === "string" ? children : "Loading visits"}
          color={Gallery.accent}
        />
      )}
      {!loading && <Text style={visitStyles.body}>{children}</Text>}
      {action && onAction && <GalleryButton label={action} onPress={onAction} />}
    </View>
  );
}
export function VisitPage({
  ref,
  children,
  style,
  contentContainerStyle,
  bounces,
  scrollEnabled,
  onScroll,
}: Pick<ScrollViewProps, "children" | "style" | "contentContainerStyle" | "bounces" | "scrollEnabled" | "onScroll"> & {
  ref?: Ref<ScrollViewInstance>;
}) {
  return (
    <SafeAreaScrollView
      ref={ref}
      contentInsetAdjustmentBehavior="automatic"
      bounces={bounces}
      scrollEnabled={scrollEnabled}
      onScroll={onScroll}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      automaticallyAdjustKeyboardInsets
      style={[visitStyles.page, style]}
      contentContainerStyle={[visitStyles.content, contentContainerStyle]}
    >
      {children}
    </SafeAreaScrollView>
  );
}
export function VisitSymbol({
  name,
  size = 14,
  color = Gallery.muted,
}: {
  name: string;
  size?: number;
  color?: string;
}) {
  return <Image source={`sf:${name}`} tintColor={color} style={{ width: size, height: size }} />;
}
export function VisitNoteInput(props: TextInputProps) {
  return (
    <TextInput
      keyboardAppearance="light"
      selectionColor={Gallery.accent}
      placeholderTextColor={Gallery.muted}
      accessibilityLabel="Notes"
      placeholder="Add a note…"
      multiline
      style={visitStyles.reflection}
      {...props}
    />
  );
}
export function VisitPrivacyNote() {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        paddingHorizontal: 20,
        paddingVertical: 20,
      }}
    >
      <VisitSymbol name="lock" size={12} color={Gallery.muted} />
      <Text style={[visitStyles.caption, { flexShrink: 1, textAlign: "center" }]}>
        Your visits are private until you choose to share one.
      </Text>
    </View>
  );
}
export function ArtworkPreviews({
  works,
  size = 42,
  limit = 5,
  overflow = false,
}: {
  works: SavedWork[];
  size?: number;
  limit?: number;
  overflow?: boolean;
}) {
  const unique = [...new Map(works.map((work) => [`${work.owner}:${work.localId}`, work])).values()];
  const hidden = unique.length - limit;
  return (
    <View style={visitStyles.previews}>
      {unique.slice(0, limit).map((work) => (
        <SavedWorkImage
          key={`${work.owner}:${work.localId}`}
          path={work.cropPath}
          syncing={cropSyncing(work)}
          title={work.title}
          contain
          style={{ width: size, height: size }}
        />
      ))}
      {overflow && hidden > 0 && (
        <View
          accessible
          accessibilityLabel={`${hidden} more ${hidden === 1 ? "artwork" : "artworks"}`}
          style={[visitStyles.more, { height: size }]}
        >
          <Text style={visitStyles.moreLabel}>+{hidden}</Text>
        </View>
      )}
    </View>
  );
}
export const visitStyles = StyleSheet.create({
  page: { flex: 1, backgroundColor: Gallery.groupedBackground },
  sheet: { backgroundColor: Gallery.groupedBackground },
  content: { ...PanelLayout, paddingTop: Spacing.two, paddingBottom: Spacing.five },
  sheetContent: { ...PanelLayout, paddingTop: Spacing.four, paddingBottom: Spacing.content },
  section: { padding: 20, gap: 12 },
  heading: { ...Typography.section, color: Gallery.ink },
  body: { fontSize: 17, lineHeight: 25, color: Gallery.ink },
  caption: { fontSize: 13, lineHeight: 18, color: Gallery.muted },
  card: {
    ...GroupedPanel,
    gap: 10,
  },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  previews: { flexDirection: "row", gap: 5, flexWrap: "wrap" },
  more: {
    minWidth: 32,
    paddingHorizontal: 6,
    borderRadius: 7,
    backgroundColor: Gallery.fill,
    alignItems: "center",
    justifyContent: "center",
  },
  moreLabel: { fontSize: 13, color: Gallery.muted },
  reflection: {
    ...Typography.body,
    color: Gallery.ink,
    padding: 0,
    minHeight: 104,
  },
  error: { fontSize: 15, lineHeight: 22, color: Gallery.destructive },
});
