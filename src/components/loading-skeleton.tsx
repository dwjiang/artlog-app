import { Fragment, type ReactNode } from "react";
import { StyleSheet, View, type DimensionValue, type StyleProp, type ViewStyle } from "react-native";
import Animated, { cubicBezier } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { VisitSeparator } from "@/components/social/visit-separator";
import { Gallery, GroupedPanel, Motion, PanelLayout, Radius, Spacing } from "@/constants/theme";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { useSafeAreaWidth } from "@/lib/ui/safe-area";

const pulse = {
  "0%": { opacity: 1 },
  "50%": { opacity: 0.45 },
  "100%": { opacity: 1 },
};
const easeInOut = cubicBezier(...Motion.easeInOut);

export function Ghost({
  width = "100%",
  height = 14,
  round = false,
  style,
}: {
  width?: DimensionValue;
  height?: number;
  round?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View
      style={[
        {
          width,
          height,
          borderRadius: round ? height / 2 : 2,
          backgroundColor: Gallery.separator,
        },
        style,
      ]}
    />
  );
}

/** A placeholder in the footprint of a 44-point button. */
export function ButtonGhost() {
  return <Ghost height={44} style={{ borderRadius: Radius.full }} />;
}

/**
 * A page whose content, or open pane, is a skeleton holds still: its scroll view sets `scrollEnabled={false}` until
 * content arrives. Skeletons inside loaded content leave the page scrolling.
 */
export function LoadingSkeleton({
  label,
  children,
  style,
  fill = false,
}: {
  label: string;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  fill?: boolean;
}) {
  const reduced = useReducedMotion();
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityState={{ busy: true }}
      pointerEvents="none"
      style={style}
    >
      <Animated.View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[
          fill && { height: "100%" },
          reduced
            ? undefined
            : {
                animationName: pulse,
                animationDuration: "1400ms",
                animationTimingFunction: easeInOut,
                animationIterationCount: "infinite",
              },
        ]}
      >
        {children}
      </Animated.View>
    </View>
  );
}

export function ParagraphSkeleton({ label = "Loading artwork information…" }: { label?: string }) {
  return (
    <LoadingSkeleton label={label}>
      <View style={{ gap: 11 }}>
        <Ghost />
        <Ghost width="92%" />
        <Ghost />
        <Ghost width="68%" />
      </View>
    </LoadingSkeleton>
  );
}

export function TextSkeleton({
  label,
  width = 120,
  height = 14,
}: {
  label: string;
  width?: DimensionValue;
  height?: number;
}) {
  return (
    <LoadingSkeleton label={label}>
      <Ghost width={width} height={height} />
    </LoadingSkeleton>
  );
}

export function PhotoStripSkeleton({ label = "Loading photos…" }: { label?: string }) {
  return (
    <LoadingSkeleton label={label}>
      <View style={{ flexDirection: "row", gap: 12 }}>
        {[0, 1, 2].map((index) => (
          <Ghost key={index} style={{ flex: 1, height: undefined, aspectRatio: 1 }} />
        ))}
      </View>
    </LoadingSkeleton>
  );
}

export function FormSkeleton({ label }: { label: string }) {
  return (
    <LoadingSkeleton label={label}>
      <View style={{ gap: 24 }}>
        {[0, 1, 2].map((index) => (
          <View key={index} style={{ gap: 10 }}>
            <Ghost width="35%" />
            <Ghost height={48} />
          </View>
        ))}
      </View>
    </LoadingSkeleton>
  );
}

export function ImageSkeleton({ label = "Loading photo…", style }: { label?: string; style?: StyleProp<ViewStyle> }) {
  return (
    <LoadingSkeleton label={label} style={style} fill>
      <Ghost style={{ height: "100%", minHeight: 1 }} />
    </LoadingSkeleton>
  );
}

export function ListSkeleton({
  label,
  rows = 4,
  avatar = false,
  grouped = false,
  card = false,
}: {
  label: string;
  rows?: number;
  avatar?: boolean;
  grouped?: boolean;
  /** Mirrors a `ListRow` card on a grouped page instead of plain rows on paper. */
  card?: boolean;
}) {
  if (card) {
    return (
      <LoadingSkeleton label={label} style={styles.listCard}>
        {Array.from({ length: rows }, (_, index) => (
          <View key={index} style={[styles.cardRow, index < rows - 1 && styles.cardSeparator]}>
            <Ghost width={avatar ? 40 : 32} height={avatar ? 40 : 32} round={avatar} />
            <View style={{ flex: 1, gap: 8 }}>
              <Ghost width={index % 2 ? "58%" : "72%"} height={16} />
              <Ghost width="46%" height={12} />
            </View>
          </View>
        ))}
      </LoadingSkeleton>
    );
  }
  return (
    <LoadingSkeleton label={label} style={{ paddingHorizontal: 20, paddingVertical: 16 }}>
      {grouped && <Ghost width="38%" height={20} style={{ marginBottom: 12 }} />}
      {Array.from({ length: rows }, (_, index) => (
        <View key={index} style={styles.row}>
          <Ghost width={avatar ? 44 : 56} height={avatar ? 44 : 56} round={avatar} />
          <View style={{ flex: 1, gap: 9 }}>
            <Ghost width={index % 2 ? "58%" : "72%"} height={17} />
            <Ghost width="87%" />
            <Ghost width="46%" height={12} />
          </View>
        </View>
      ))}
    </LoadingSkeleton>
  );
}

export function FeedSkeleton({ label = "Loading visits…", profile = false }: { label?: string; profile?: boolean }) {
  return (
    <LoadingSkeleton label={label}>
      {[0, 1].map((index) => (
        <Fragment key={index}>
          {index > 0 && <VisitSeparator />}
          <View style={styles.feedPost}>
            {profile ? (
              <Ghost width="52%" height={15} />
            ) : (
              <View style={{ flexDirection: "row", gap: 10, alignItems: "center" }}>
                <Ghost width={42} height={42} round />
                <View style={{ flex: 1, gap: 8 }}>
                  <Ghost width="52%" height={17} />
                  <Ghost width="40%" height={13} />
                </View>
              </View>
            )}
            <Ghost width="78%" height={22} />
            {!profile && (
              <View style={{ gap: 8 }}>
                <Ghost width="95%" height={15} />
                <Ghost width="65%" height={15} />
              </View>
            )}
            <View style={{ marginHorizontal: -Spacing.content }}>
              <Ghost height={249} style={{ borderRadius: 0 }} />
            </View>
            <View style={{ flexDirection: "row", gap: 22 }}>
              <Ghost width={48} height={24} />
              <Ghost width={48} height={24} />
            </View>
            <Ghost width="87%" />
          </View>
        </Fragment>
      ))}
    </LoadingSkeleton>
  );
}

export function ArtworkSkeleton({ label = "Opening artwork…" }: { label?: string }) {
  return (
    <LoadingSkeleton label={label} style={{ paddingTop: 8 }}>
      <View style={PanelLayout}>
        <Ghost width="95%" style={{ alignSelf: "center", height: undefined, aspectRatio: 1.25, maxHeight: 360 }} />
        <View style={{ ...GroupedPanel, gap: 12 }}>
          <Ghost width="65%" height={32} />
          <Ghost width="80%" height={18} />
          <Ghost width="38%" />
          <Ghost height={62} style={{ borderRadius: 19 }} />
        </View>
        <View style={{ ...GroupedPanel, gap: 11 }}>
          <Ghost width="50%" height={24} />
          <Ghost />
          <Ghost />
          <Ghost width="72%" />
        </View>
      </View>
    </LoadingSkeleton>
  );
}

export function VisitSkeleton({ label = "Loading visit…", heading = true }: { label?: string; heading?: boolean }) {
  return (
    <LoadingSkeleton label={label} style={!heading && { padding: Spacing.content }}>
      <View style={{ gap: PanelLayout.gap }}>
        {heading && (
          <>
            <View style={styles.listCard}>
              {[0, 1, 2].map((index) => (
                <View key={index} style={[styles.cardRow, { minHeight: 56 }, index < 2 && styles.cardSeparator]}>
                  <Ghost width={20} height={20} />
                  <Ghost width={index === 0 ? "68%" : "26%"} height={16} />
                  {index > 0 && <Ghost width="32%" style={{ marginLeft: "auto" }} />}
                </View>
              ))}
            </View>
            <View style={{ ...GroupedPanel, gap: Spacing.three, minHeight: 146 }}>
              <Ghost width="26%" height={22} />
              <Ghost width="91%" />
              <Ghost width="60%" />
            </View>
            <Ghost width="38%" height={22} style={{ marginVertical: Spacing.compact }} />
          </>
        )}
        <View style={{ flexDirection: "row", gap: Spacing.compact }}>
          {[0, 1].map((index) => (
            <View key={index} style={{ flex: 1, gap: 10 }}>
              <Ghost style={{ height: undefined, aspectRatio: 0.85 }} />
              <Ghost width="86%" height={17} />
              <Ghost width="63%" />
            </View>
          ))}
        </View>
      </View>
    </LoadingSkeleton>
  );
}

// The first four salon placements from nextWallLayout, in fractions of the wall's width.
const WALL_PIECES = [
  { x: 0.05, y: 0.06, width: 0.52, height: 0.65 },
  { x: 0.62, y: 0.12, width: 0.3, height: 0.375 },
  { x: 0.05, y: 0.87, width: 0.24, height: 0.24 },
  { x: 0.34, y: 0.87, width: 0.4, height: 0.32 },
];

/** A full-bleed wall with framed pieces and their labels, as WallGallery hangs them. */
export function WallSkeleton({ label = "Opening wall…" }: { label?: string }) {
  const width = useSafeAreaWidth();
  const { left } = useSafeAreaInsets();
  return (
    <LoadingSkeleton label={label} style={{ height: 580 }} fill>
      {WALL_PIECES.map((piece, index) => (
        <View
          key={index}
          style={{
            position: "absolute",
            left: left + piece.x * width,
            top: piece.y * width,
            width: piece.width * width,
          }}
        >
          <Ghost height={piece.height * width} />
          <View style={{ marginTop: 17, gap: 8 }}>
            <Ghost width="55%" height={10} />
            <Ghost width="85%" height={10} />
          </View>
        </View>
      ))}
    </LoadingSkeleton>
  );
}

const styles = StyleSheet.create({
  listCard: { paddingHorizontal: 16, borderRadius: Radius.panel, backgroundColor: Gallery.surface },
  cardRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 14 },
  cardSeparator: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: Gallery.separator },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingVertical: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: Gallery.separator,
  },
  feedPost: {
    backgroundColor: Gallery.surface,
    gap: Spacing.compact,
    paddingHorizontal: Spacing.content,
    paddingVertical: Spacing.three,
  },
});
