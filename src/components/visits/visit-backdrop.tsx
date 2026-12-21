import { Image } from "expo-image";
import { useState } from "react";
import { StyleSheet, View, type ImageStyle, type StyleProp, type ViewStyle } from "react-native";

import { SavedWorkImage } from "@/components/collection/saved-work-image";
import { placeholderTone } from "@/components/image-placeholder";
import type { MuseumPhoto } from "@/lib/venue/use-museum-photo";

type VisitWork = { cropPath: string | null; title: string };

/** Switch the foreground, photo and scrim together so the labels keep their contrast while either image loads. */
export function useVisitBackdrop({
  works,
  museumPhoto,
  name = "museum",
  scrim,
  watermark,
  blurRadius,
}: {
  works: VisitWork[];
  museumPhoto?: MuseumPhoto;
  name?: string;
  scrim: StyleProp<ViewStyle>;
  watermark: StyleProp<ImageStyle>;
  blurRadius?: number;
}) {
  const hero = works.find((work) => work.cropPath);
  const source = hero?.cropPath ?? museumPhoto?.imageUrl;
  const [displayed, setDisplayed] = useState<string>();
  if (displayed && displayed !== source) setDisplayed(undefined);
  const onPhoto = !!source && displayed === source;
  const tone = placeholderTone(name);
  const backdrop = (
    <View style={[StyleSheet.absoluteFill, !onPhoto && { backgroundColor: tone.ground }]}>
      {!onPhoto && (
        <Image
          source="sf:building.columns.fill"
          accessible={false}
          tintColor={tone.deep}
          style={[{ position: "absolute" }, watermark]}
        />
      )}
      {source && (
        <View key={source} style={[StyleSheet.absoluteFill, !onPhoto && { opacity: 0 }]}>
          {hero ? (
            <SavedWorkImage
              path={hero.cropPath}
              title={hero.title}
              blurRadius={blurRadius}
              onLoad={() => setDisplayed(source)}
              style={[StyleSheet.absoluteFill, { borderRadius: 0 }]}
            />
          ) : (
            <Image
              source={source}
              accessible={false}
              accessibilityLabel={`Photo of ${name}`}
              blurRadius={blurRadius}
              style={StyleSheet.absoluteFill}
              onDisplay={() => setDisplayed(source)}
            />
          )}
          <View style={[StyleSheet.absoluteFill, scrim]} />
        </View>
      )}
    </View>
  );
  return { backdrop, onPhoto, shownMuseumPhoto: onPhoto && !hero ? museumPhoto : undefined };
}
