import { Image } from "expo-image";
import type { ComponentProps, ReactNode } from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";

import { Gallery, GroupedPanel, Spacing, Typography } from "@/constants/theme";

import { ActionStack } from "./action-stack";
import { GalleryButton } from "./collection/gallery-button";
import { ThemedText as Text } from "./themed-text";

export type EmptyAction = { label: string; icon?: ComponentProps<typeof GalleryButton>["icon"]; onPress: () => void };

/**
 * A page that shows only an empty state stays put unless it overflows the screen: its scroll view sets
 * `bounces={false}`, since iOS lets a large title drag content that fits even when `alwaysBounceVertical` is off.
 * A page with pull-to-refresh keeps bouncing so the pull still works.
 */
export function EmptyState({
  title,
  detail,
  visual,
  children,
  footnote,
  compact = false,
  compactTitle = false,
  inset = true,
}: {
  title: string;
  detail?: string;
  visual?: ReactNode;
  children?: ReactNode;
  footnote?: string;
  compact?: boolean;
  compactTitle?: boolean;
  inset?: boolean;
}) {
  const { fontScale } = useWindowDimensions();
  return (
    <View style={[styles.root, inset && !compact && styles.inset, compact && styles.compact]}>
      {visual && <View style={styles.visual}>{visual}</View>}
      <View style={styles.copy}>
        <Text
          variant="display"
          accessibilityRole="header"
          lineBreakStrategyIOS="push-out"
          style={[
            compact || !visual
              ? styles.smallTitle
              : compactTitle || fontScale > 1.3
                ? styles.mediumTitle
                : styles.title,
            styles.centeredText,
          ]}
        >
          {title}
        </Text>
        {detail && (
          <Text lineBreakStrategyIOS="push-out" style={[styles.detail, styles.centeredText]}>
            {detail}
          </Text>
        )}
      </View>
      {children && <View style={styles.actions}>{children}</View>}
      {footnote && (
        <Text lineBreakStrategyIOS="push-out" style={[styles.footnote, styles.centeredText]}>
          {footnote}
        </Text>
      )}
    </View>
  );
}

/** An empty state's primary button with an optional text button flush beneath it. */
export function EmptyActions({ action, secondaryAction }: { action?: EmptyAction; secondaryAction?: EmptyAction }) {
  return (
    <ActionStack
      textActions={
        secondaryAction && <GalleryButton label={secondaryAction.label} onPress={secondaryAction.onPress} fullWidth />
      }
    >
      {action && (
        <GalleryButton label={action.label} icon={action.icon} onPress={action.onPress} variant="filled" fullWidth />
      )}
    </ActionStack>
  );
}

/**
 * An empty state set as a white card in the page gutter, for a section that sits under other content. `visual` trails
 * the text, or follows it at large text sizes.
 */
export function EmptyCard({
  title,
  detail,
  visual,
  action,
  secondaryAction,
}: {
  title: string;
  detail?: string;
  visual?: ReactNode;
  action?: EmptyAction;
  secondaryAction?: EmptyAction;
}) {
  const { fontScale } = useWindowDimensions();
  return (
    <View style={styles.card}>
      <View
        style={[
          styles.cardHeading,
          !detail && styles.cardHeadingCentered,
          fontScale > 1.3 && styles.cardHeadingStacked,
        ]}
      >
        <View style={styles.cardCopy}>
          <Text accessibilityRole="header" style={styles.cardTitle}>
            {title}
          </Text>
          {detail && <Text style={styles.cardDetail}>{detail}</Text>}
        </View>
        {visual}
      </View>
      {(action || secondaryAction) && (
        <View style={styles.cardActions}>
          {action && (
            <GalleryButton
              label={action.label}
              icon={action.icon}
              onPress={action.onPress}
              variant="filled"
              size="compact"
            />
          )}
          {secondaryAction && (
            <GalleryButton label={secondaryAction.label} onPress={secondaryAction.onPress} size="compact" />
          )}
        </View>
      )}
    </View>
  );
}

export function EmptySymbol({
  name,
  size = 76,
  tone = "muted",
}: {
  name: string;
  size?: number;
  tone?: "muted" | "accent";
}) {
  const symbolSize = size * (tone === "accent" ? 0.48 : 0.38);
  return (
    <View
      accessibilityElementsHidden
      style={[
        styles.symbol,
        { width: size, height: size, borderRadius: size / 2 },
        tone === "accent" && { backgroundColor: Gallery.highlight },
      ]}
    >
      <Image
        source={`sf:${name}`}
        tintColor={Gallery[tone]}
        style={{ width: symbolSize, height: symbolSize }}
        accessible={false}
      />
    </View>
  );
}

export function SearchEmptyState({
  title = "No results found.",
  detail,
  onClear,
  clearLabel = "Clear search",
}: {
  title?: string;
  detail: string;
  clearLabel?: string;
  onClear?: () => void;
}) {
  return (
    <EmptyState title={title} detail={detail} visual={<EmptySymbol name="magnifyingglass" size={132} />}>
      {onClear && <GalleryButton label={clearLabel} variant="filled" fullWidth onPress={onClear} />}
    </EmptyState>
  );
}

const styles = StyleSheet.create({
  root: { gap: 24, width: "100%", maxWidth: 520, alignSelf: "center" },
  // No bottom padding: trailing space would make an empty page that fits the screen scroll.
  inset: { paddingHorizontal: 20, paddingTop: 36 },
  compact: {
    ...GroupedPanel,
    gap: Spacing.compact,
  },
  copy: { gap: 10, alignItems: "center" },
  visual: { alignItems: "center" },
  centeredText: { textAlign: "center" },
  title: { fontSize: 40, lineHeight: 46, maxWidth: 330 },
  mediumTitle: { fontSize: 32, lineHeight: 40 },
  smallTitle: { fontSize: 26, lineHeight: 32 },
  detail: { color: Gallery.muted, fontSize: 15, lineHeight: 23 },
  footnote: { color: Gallery.muted, fontSize: 12, lineHeight: 18 },
  actions: { gap: 8, alignItems: "stretch" },
  card: {
    ...GroupedPanel,
    marginHorizontal: Spacing.three,
    marginTop: Spacing.compact,
    gap: Spacing.one,
  },
  cardHeading: { flexDirection: "row", alignItems: "flex-start", gap: Spacing.compact },
  cardHeadingCentered: { alignItems: "center" },
  cardHeadingStacked: { flexDirection: "column", alignItems: "flex-start" },
  cardCopy: { flexGrow: 1, flexShrink: 1, gap: Spacing.one },
  cardTitle: { ...Typography.section, color: Gallery.ink },
  cardDetail: { fontSize: 14, lineHeight: 21, color: Gallery.muted },
  cardActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 10,
    marginTop: Spacing.compact,
  },
  symbol: {
    width: 76,
    height: 76,
    borderRadius: 38,
    // Avatar blue, not fill, so the circle still shows on grouped (gray) pages.
    backgroundColor: Gallery.avatar,
    alignItems: "center",
    justifyContent: "center",
  },
});
