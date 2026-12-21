import { Image } from "expo-image";
import { useState, type ComponentRef, type ReactNode, type Ref } from "react";
import { StyleSheet, View } from "react-native";

import { ThemedText, useTextScale } from "@/components/themed-text";
import { Gallery, GroupedPanel, Spacing, Typography } from "@/constants/theme";
import { ARTIST_LINE_SEPARATOR } from "@/lib/catalog/artist-line";

export function ArtworkIdentity({
  title,
  artist,
  date,
  medium,
  institution,
  onOpenArtist,
  beforeTitle,
  headingRef,
  onHeadingLayout,
  selectable,
  children,
}: {
  title: string;
  artist?: string;
  date?: string | null;
  medium?: string;
  institution?: string;
  /** Makes the artist's name a link. */
  onOpenArtist?: () => void;
  beforeTitle?: ReactNode;
  headingRef?: Ref<ComponentRef<typeof ThemedText>>;
  onHeadingLayout?: () => void;
  selectable?: boolean;
  children?: ReactNode;
}) {
  const [pressed, setPressed] = useState(false);
  return (
    <View style={styles.identity}>
      {beforeTitle}
      <ThemedText
        variant="display"
        style={title.length > 25 ? styles.longTitle : styles.title}
        accessibilityRole="header"
        ref={headingRef}
        onLayout={onHeadingLayout}
        selectable={selectable}
      >
        {title}
      </ThemedText>
      {(!!artist || !!date) && (
        <ThemedText style={styles.attribution} selectable={selectable}>
          {artist && onOpenArtist ? (
            <ThemedText
              accessibilityRole="link"
              suppressHighlighting
              onPressIn={() => setPressed(true)}
              onPressOut={() => setPressed(false)}
              onPress={onOpenArtist}
              style={[styles.attribution, styles.link, pressed && styles.pressed]}
            >
              {artist}
            </ThemedText>
          ) : (
            artist
          )}
          {!!artist && !!date && ARTIST_LINE_SEPARATOR}
          {date}
        </ThemedText>
      )}
      {!!medium && <Metadata icon="sf:paintbrush.pointed" text={medium} selectable={selectable} />}
      {!!institution && <Metadata icon="sf:building.columns" text={institution} selectable={selectable} />}
      {children}
    </View>
  );
}

function Metadata({ icon, text, selectable }: { icon: string; text: string; selectable?: boolean }) {
  const scale = useTextScale();
  const size = 16 * scale;
  const marginTop = (Typography.secondary.lineHeight * scale - size) / 2;
  return (
    <View style={styles.metadata}>
      <Image
        source={icon}
        tintColor={Gallery.muted}
        style={{ width: size, height: size, marginTop }}
        accessible={false}
      />
      <ThemedText variant="secondary" themeColor="textSecondary" selectable={selectable} style={{ flexShrink: 1 }}>
        {text}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  identity: { ...GroupedPanel, gap: Spacing.two },
  title: { fontSize: 32, lineHeight: 37, letterSpacing: -1 },
  longTitle: { fontSize: 29, lineHeight: 34, letterSpacing: -1 },
  attribution: { fontSize: 16, lineHeight: 22 },
  link: { color: Gallery.accent, fontWeight: "500" },
  pressed: { backgroundColor: Gallery.highlight },
  metadata: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
});
