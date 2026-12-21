import type { DynamicTypeSizeValue } from "@expo/ui/swift-ui/modifiers";
import type { NativeStackNavigationOptions } from "expo-router";
import { Platform, StyleSheet, type TextStyle, type ViewStyle } from "react-native";

import { isIOS26OrLater } from "@/lib/ios-version";
import { WALL_COLORS } from "@/shared/wall/defaults";

/** Flat pastel grounds, each with a deeper tone of the same hue for a symbol or shape drawn on it. */
const Pastels = {
  blue: { ground: "#E3EAFB", deep: "#B7C6EE" },
  peach: { ground: "#F9E2D4", deep: "#EDBEA2" },
  mint: { ground: "#DCEFE5", deep: "#A9D6BE" },
  lilac: { ground: "#E8E4F7", deep: "#C4BAEA" },
  butter: { ground: "#F8EDC9", deep: "#E6CF84" },
  stone: { ground: "#EEECE6", deep: "#D3CEC1" },
} as const;

export const Gallery = {
  ink: "#1B2531",
  muted: "#5F6B78",
  widgetCaption: "#51565B",
  paper: "#FFFFFF",
  groupedBackground: "#F0F3F7",
  surface: "#FFFFFF",
  fill: "#F0F3F7",
  avatar: "#E1E7F2",
  accent: "#254FD4",
  accentPressed: "#1F42B3",
  highlight: "#E8EDFC",
  segmentTrack: "#F0F3F7",
  segmentSelection: "#FFFFFF",
  separator: "#DCE1E8",
  controlBorder: "#8793A2",
  success: "#2F6846",
  warning: "#865A15",
  destructive: "#B42318",
  softBorder: "#DCE1E8",
  accentBorder: "#C4D0F4",
  sage: "#CDD0CA",
  colors: WALL_COLORS,
  pastels: Pastels,
  /** Missing-picture tiles, each with a deeper tone for its symbol. */
  placeholders: [Pastels.blue, Pastels.peach, Pastels.mint, Pastels.lilac, Pastels.butter, Pastels.stone],
} as const;

export const Colors = {
  light: {
    text: Gallery.ink,
    background: Gallery.groupedBackground,
    backgroundElement: Gallery.surface,
    backgroundSelected: Gallery.highlight,
    textSecondary: Gallery.muted,
    accent: Gallery.accent,
    success: Gallery.success,
    warning: Gallery.warning,
    error: Gallery.destructive,
    controlBorder: Gallery.controlBorder,
    separator: Gallery.separator,
    overlayScrim: "rgba(17, 17, 17, 0.72)",
    overlayText: "#FFFFFF",
    // The Camera app's focus-box yellow, so tap-to-focus reads as the familiar system control.
    cameraFocus: "#FFD60A",
  },
  dark: {
    text: "#ffffff",
    background: "#000000",
    backgroundElement: "#212225",
    backgroundSelected: "#2E3135",
    textSecondary: "#B0B4BA",
    accent: "#208AEF",
    success: "#34C759",
    warning: "#FF9500",
    overlayScrim: "rgba(0, 0, 0, 0.55)",
    overlayText: "#ffffff",
  },
} as const;

export type ThemeColor = keyof typeof Colors.light;

export const Fonts = {
  sans: "system-ui",
  display: "SpaceGrotesk-SemiBold",
  serif: "ui-serif",
  rounded: "ui-rounded",
  mono: "ui-monospace",
} as const;

export const Typography = {
  wordmark: { fontFamily: Fonts.display, fontSize: 36, lineHeight: 46, letterSpacing: -1.2 },
  display: { fontFamily: Fonts.display, fontSize: 30, lineHeight: 39, letterSpacing: -0.8 },
  pageTitle: { fontFamily: Fonts.display, fontSize: 35, lineHeight: 45, letterSpacing: -1 },
  section: { fontFamily: Fonts.display, fontSize: 20, lineHeight: 26, letterSpacing: -0.4 },
  body: { fontSize: 16, lineHeight: 24 },
  secondary: { fontSize: 14, lineHeight: 21 },
  metadata: { fontSize: 12, lineHeight: 18 },
  eyebrow: { fontSize: 13, lineHeight: 18, fontWeight: "500", letterSpacing: 1.1, textTransform: "uppercase" },
  button: { fontSize: 16, lineHeight: 22, fontWeight: "600" },
} as const satisfies Record<string, TextStyle>;

export type TextRole = keyof typeof Typography;

/** White text on artwork photos: a scrim darkening the lower part, and a shadow for bright patches it lets through. */
export const OnPhoto = {
  scrim: { experimental_backgroundImage: "linear-gradient(180deg, rgba(0, 0, 0, 0) 30%, rgba(10, 14, 20, 0.78) 100%)" },
  textShadow: {
    textShadowColor: "rgba(0, 0, 0, 0.35)",
    textShadowRadius: 6,
    textShadowOffset: { width: 0, height: 1 },
  },
  muted: "rgba(255, 255, 255, 0.72)",
} satisfies { scrim: ViewStyle; textShadow: TextStyle; muted: string };

export const Spacing = {
  half: 2,
  one: 4,
  two: 8,
  compact: 12,
  three: 16,
  content: 20,
  four: 24,
  five: 32,
  six: 64,
} as const;

export const Radius = {
  artwork: 0,
  thumbnail: 2,
  button: 6,
  input: 6,
  card: 12,
  panel: 26,
  sheet: 16,
  full: 9999,
} as const;

export const GroupedPanel = {
  backgroundColor: Gallery.surface,
  borderRadius: Radius.panel,
  padding: 18,
} as const satisfies ViewStyle;

export const PanelCorners = {
  first: { borderTopLeftRadius: Radius.panel, borderTopRightRadius: Radius.panel },
  last: { borderBottomLeftRadius: Radius.panel, borderBottomRightRadius: Radius.panel },
} as const;

export const PanelLayout = {
  paddingHorizontal: Spacing.three,
  gap: Spacing.compact,
} as const satisfies ViewStyle;

export const PaperShadow = {
  boxShadow: "0 13px 18px -9px #21190857, 0 2px 4px #151b2226",
} as const satisfies ViewStyle;

export const PinnedFooterBorder = {
  borderTopWidth: StyleSheet.hairlineWidth,
  borderTopColor: Gallery.separator,
} as const;

export const NavigationTheme = {
  headerTintColor: Gallery.accent,
  headerBackButtonDisplayMode: "minimal",
  headerTitleStyle: { color: Gallery.ink },
  headerLargeTitleStyle: { color: Gallery.ink, fontFamily: Fonts.display },
  headerShadowVisible: false,
  contentStyle: { backgroundColor: Gallery.groupedBackground },
  // Ends editing as a screen disappears; otherwise UIKit refocuses the field, keyboard and all, when it reappears.
  keyboardHandlingEnabled: true,
} as const satisfies NativeStackNavigationOptions;

/** Automatic scroll insets work on every iOS version; before native scroll edges, the bar supplies its own blur. */
export const TransparentHeader = {
  headerTransparent: true,
  headerBlurEffect: isIOS26OrLater() ? undefined : "systemMaterial",
} as const satisfies NativeStackNavigationOptions;

/**
 * For detail pages under `useScrollTitle`. The bar draws its title clear while the in-content heading shows; the title
 * itself stays set so the long-press back menu of a screen pushed from here names this page.
 */
export const ScrollTitleHeader = {
  ...TransparentHeader,
  title: "",
  headerTitleStyle: { ...NavigationTheme.headerTitleStyle, color: "transparent" },
} as const satisfies NativeStackNavigationOptions;

export const LargeTitleHeader = {
  ...TransparentHeader,
  headerLargeTitleEnabled: true,
  // An opaque large-header background hides the re-expanded title on iOS 26.
  headerLargeStyle: { backgroundColor: "transparent" },
  headerLargeTitleShadowVisible: false,
} as const satisfies NativeStackNavigationOptions;

export const BottomTabInset = Platform.select({ ios: 50, android: 80 }) ?? 0;
export const MaxContentWidth = 800;
/**
 * `maxFontSizeMultiplier` for compact bars such as the mini player and the visit band. Like the navigation and tab bars,
 * they follow every standard text size, then stop growing at accessibility sizes so their lines still fit.
 */
export const CompactBarMaxTextScale = 1.4;
/** The SwiftUI `dynamicTypeSize` ceiling matching `CompactBarMaxTextScale`: the largest standard size. */
export const CompactBarMaxTypeSize = "xxxLarge" satisfies DynamicTypeSizeValue;
/**
 * The largest point size display-face text reaches with Dynamic Type. React Native breaks a word wider than its line
 * mid-word, without a hyphen; at 52 points a 12-letter word (about 6.4 em of Space Grotesk) still fits the 335-point
 * column of a 375-point-wide iPhone. Headings stop growing there, as iOS large titles do at 34, while body text grows on.
 */
export const DisplayMaxFontSize = 52;

export const Motion = {
  press: 120,
  state: 180,
  enter: 240,
  exit: 180,
  easeOut: [0.23, 1, 0.32, 1],
  easeInOut: [0.77, 0, 0.175, 1],
} as const;
