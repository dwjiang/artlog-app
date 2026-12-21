import { BlurView } from "expo-blur";
import { Image } from "expo-image";
import { useRouter } from "expo-router";
import { useIsFocused } from "expo-router/react-navigation";
import { StatusBar } from "expo-status-bar";
import { createContext, use } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { GlassSurface } from "@/components/glass-surface";
import { ThemedText as Text } from "@/components/themed-text";
import { Colors, CompactBarMaxTextScale, Gallery, OnPhoto, Radius, Spacing } from "@/constants/theme";
import { useReduceTransparency } from "@/hooks/use-reduce-transparency";
import { useLocalOwner } from "@/lib/account/owner-store";
import { formatVisitStart } from "@/lib/journal/history";
import { useVisitWorks } from "@/lib/journal/use-visit-works";
import { useHorizontalSafeAreaPadding } from "@/lib/ui/safe-area";
import { useCurrentMuseumPhoto } from "@/lib/venue/use-museum-photo";
import { useStartVisit } from "@/lib/venue/use-start-visit";
import { useVenue } from "@/lib/venue/use-venue";
import type { CurrentVisit } from "@/lib/venue/venue-reducer";

import { SafeAreaBand } from "../../../modules/safe-area-band/src";
import { useVisitBackdrop } from "./visit-backdrop";

/**
 * Set by the tab layout. Tab screens' own safe areas grow by the band, so the band reads the window's top inset from
 * outside them; it hides with the tab bar.
 */
export const VisitBandLayout = createContext<{ windowTop: number; tabBarHidden: boolean }>({
  windowTop: 0,
  tabBarHidden: false,
});

/**
 * The open visit across the top of a tab, under the status bar. Render it after the tab's stack: it pushes the tab's
 * header and content down by its height. Tapping it opens the visit. `onCamera` leaves out the band's own Scan button
 * and lets the blurred camera show through the visit photo. `beforeVisit` also shows it at a museum before the visit,
 * with Start visit where End will be.
 */
export function VisitBand({ onCamera = false, beforeVisit = false }: { onCamera?: boolean; beforeVisit?: boolean }) {
  const router = useRouter();
  const focused = useIsFocused();
  const { windowTop, tabBarHidden } = use(VisitBandLayout);
  const reduceTransparency = useReduceTransparency();
  const { visit, venue, ready } = useVenue();
  const { works, loading, error } = useVisitWorks(visit?.localId, useLocalOwner());
  const { starting, start, choose } = useStartVisit({ openCamera: !onCamera });
  const museumPhoto = useCurrentMuseumPhoto();
  const padding = useHorizontalSafeAreaPadding();
  const visible = !tabBarHidden && !!(visit || (beforeVisit && ready));
  const allowPhoto = visible && !reduceTransparency;
  const name = visit?.venueName ?? (ready?.kind === "here" ? ready.venue.name : undefined);
  const { backdrop, onPhoto } = useVisitBackdrop({
    works: allowPhoto ? works : [],
    museumPhoto: allowPhoto ? museumPhoto : undefined,
    name,
    scrim: styles.scrim,
    watermark: styles.watermark,
    blurRadius: BLUR_RADIUS,
  });
  if (!visible) return null;
  const blend = onCamera && onPhoto;
  return (
    <SafeAreaBand style={[styles.band, !onCamera && styles.headerGap]}>
      <View style={[styles.surface, { paddingTop: windowTop }, padding]}>
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[StyleSheet.absoluteFill, styles.passThrough]}
        >
          {blend && (
            <BlurView tint="systemUltraThinMaterialDark" intensity={CAMERA_BLUR} style={StyleSheet.absoluteFill} />
          )}
          <View style={[StyleSheet.absoluteFill, blend && styles.blend]}>{backdrop}</View>
          {blend && <View style={[StyleSheet.absoluteFill, styles.blendScrim]} />}
        </View>
        {visit ? (
          <OpenVisitRow
            visit={visit}
            here={visit.venueId === venue?.venueId}
            onCamera={onCamera}
            onPhoto={onPhoto}
            count={loading || error ? undefined : `${works.length} ${works.length === 1 ? "artwork" : "artworks"}`}
          />
        ) : (
          ready && (
            <View style={styles.row}>
              <BandButton
                label={name ?? "Which museum?"}
                onPhoto={onPhoto}
                hint="Opens the museum chooser"
                chevron="chevron.down"
                onPress={() => router.push("/venue-picker")}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityHint={ready.kind === "here" ? undefined : "Opens the museum chooser"}
                accessibilityState={{ disabled: starting, busy: starting }}
                disabled={starting}
                onPress={() => (ready.kind === "here" ? start(ready.venue.venueId) : choose())}
                style={({ pressed }) => [styles.action, pressed && styles.pressed]}
              >
                <View style={[styles.pill, styles.startPill, onPhoto && styles.inversePill]}>
                  <Text
                    type="smallBold"
                    maxFontSizeMultiplier={CompactBarMaxTextScale}
                    style={[styles.start, onPhoto && styles.inverseLabel]}
                  >
                    Start visit
                  </Text>
                </View>
              </Pressable>
            </View>
          )
        )}
        {focused && <StatusBar style={onPhoto ? "light" : "dark"} />}
      </View>
    </SafeAreaBand>
  );
}

function OpenVisitRow({
  visit,
  here,
  onCamera,
  onPhoto,
  count,
}: {
  visit: CurrentVisit;
  /** Away from its museum the visit is paused, not over: only the person ends it. */
  here: boolean;
  onCamera: boolean;
  onPhoto: boolean;
  count?: string;
}) {
  const router = useRouter();
  const tone = onPhoto ? "dark" : "light";
  return (
    <View style={styles.row}>
      <BandButton
        label={visit.venueName}
        onPhoto={onPhoto}
        accessibilityLabel={here ? `Visiting ${visit.venueName}` : `Visit open at ${visit.venueName}`}
        value={[`since ${formatVisitStart(visit.startedAt, visit.timeZone)}`, count].filter(Boolean).join(", ")}
        hint="Opens the visit"
        chevron="chevron.right"
        onPress={() => router.push({ pathname: "/journal/[visitId]", params: { visitId: visit.localId } })}
      />
      {!onCamera && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Scan"
          accessibilityHint="Opens the camera"
          onPress={() => router.navigate("/scan")}
          style={({ pressed }) => [styles.action, pressed && styles.pressed]}
        >
          <GlassSurface isInteractive tone={tone} style={[styles.glass, styles.circle]}>
            <Image source="sf:camera.viewfinder" tintColor={onPhoto ? ON_PHOTO : Gallery.ink} style={styles.icon} />
          </GlassSurface>
        </Pressable>
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="End visit"
        accessibilityHint="Opens a review before saving and ending the visit"
        onPress={() =>
          router.push({ pathname: "/journal/[visitId]", params: { visitId: visit.localId, endVisit: "true" } })
        }
        style={({ pressed }) => [styles.action, pressed && styles.pressed]}
      >
        <GlassSurface isInteractive tone={tone} style={[styles.glass, styles.pill]}>
          <Text
            type="smallBold"
            maxFontSizeMultiplier={CompactBarMaxTextScale}
            style={[styles.end, onPhoto && styles.onPhoto]}
          >
            End
          </Text>
        </GlassSurface>
      </Pressable>
    </View>
  );
}

/** The museum's name across the band; it opens the visit, or the chooser before one starts. */
function BandButton({
  label,
  onPhoto,
  accessibilityLabel = label,
  value,
  hint,
  chevron,
  onPress,
}: {
  label: string;
  onPhoto: boolean;
  accessibilityLabel?: string;
  value?: string;
  hint: string;
  chevron: "chevron.right" | "chevron.down";
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityValue={value === undefined ? undefined : { text: value }}
      accessibilityHint={hint}
      onPress={onPress}
      style={({ pressed }) => [styles.visit, pressed && styles.pressed]}
    >
      <Image source="sf:building.columns.fill" tintColor={onPhoto ? ON_PHOTO : Gallery.ink} style={styles.icon} />
      <Text
        numberOfLines={1}
        maxFontSizeMultiplier={CompactBarMaxTextScale}
        style={[styles.name, onPhoto && styles.onPhoto]}
      >
        {label}
      </Text>
      <Image
        source={`sf:${chevron}`}
        tintColor={onPhoto ? ON_PHOTO : Gallery.ink}
        style={chevron === "chevron.down" ? styles.chevronDown : styles.chevron}
      />
    </Pressable>
  );
}

const ON_PHOTO = Colors.light.overlayText;
const BLUR_RADIUS = 6;
const CAMERA_BLUR = 60;
const BUTTON_SIZE = 34;

const styles = StyleSheet.create({
  band: { position: "absolute", top: 0, left: 0, right: 0, pointerEvents: "box-none" },
  // A clear strip inside the reserved safe area keeps the header's glass buttons off the photo; the camera spaces its
  // own controls.
  headerGap: { paddingBottom: Spacing.compact },
  surface: { overflow: "hidden" },
  passThrough: { pointerEvents: "none" },
  scrim: { backgroundColor: "rgba(10, 14, 20, 0.58)" },
  blend: { opacity: 0.6 },
  // Keeps white text above 4.5:1 over a white wall, even with a bright photo in the blend.
  blendScrim: { backgroundColor: "rgba(10, 14, 20, 0.35)" },
  watermark: { right: -16, bottom: -36, width: 128, height: 128 },
  row: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.two,
    paddingLeft: Spacing.three,
    paddingRight: Spacing.compact,
  },
  visit: { flex: 1, minHeight: 44, flexDirection: "row", alignItems: "center", gap: Spacing.two },
  pressed: { opacity: 0.7 },
  icon: { width: 18, height: 18 },
  chevron: { width: 9, height: 14 },
  chevronDown: { width: 12, height: 12 },
  name: { flexShrink: 1, fontSize: 17, lineHeight: 22, fontWeight: "600" },
  onPhoto: { color: ON_PHOTO, ...OnPhoto.textShadow },
  // The touch target surrounds the smaller glass surface so clipping cannot trim its tappable margin.
  action: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  glass: { borderRadius: Radius.full, overflow: "hidden" },
  circle: { width: BUTTON_SIZE, height: BUTTON_SIZE, alignItems: "center", justifyContent: "center" },
  pill: { minHeight: BUTTON_SIZE, justifyContent: "center", paddingHorizontal: Spacing.three },
  end: { fontSize: 15, lineHeight: 20 },
  startPill: { borderRadius: Radius.full, backgroundColor: Gallery.accent },
  start: { color: Gallery.paper, fontSize: 15, lineHeight: 20 },
  inversePill: { backgroundColor: Gallery.paper },
  inverseLabel: { color: Gallery.accent },
});
