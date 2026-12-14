import { Image } from "expo-image";
import { View } from "react-native";

import { ImagePlaceholder } from "@/components/image-placeholder";
import { Gallery, Radius } from "@/constants/theme";

export function ArtworkThumbnail({ uri, title, size = 44 }: { uri?: string; title: string; size?: number }) {
  const frame = { width: size, height: size, borderRadius: Radius.thumbnail };
  if (!uri) return <ImagePlaceholder subject="artwork" seed={title} style={frame} />;
  return (
    <View style={[frame, { overflow: "hidden", backgroundColor: Gallery.fill }]}>
      <Image
        source={uri}
        cachePolicy={uri.startsWith("file:") ? "memory" : "disk"}
        contentFit="cover"
        style={{ width: "100%", height: "100%" }}
      />
    </View>
  );
}
