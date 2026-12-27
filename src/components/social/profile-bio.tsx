import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { MotionPressable } from "@/components/motion-pressable";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery } from "@/constants/theme";
import type { Mention } from "@/lib/social/types";

import { TaggedText } from "./tagged-text";

export function ProfileBio({ text, mentions }: { text: string; mentions?: readonly Mention[] }) {
  const [expanded, setExpanded] = useState(false);
  const [long, setLong] = useState(false);
  return (
    <View>
      <Text
        style={[styles.bio, { position: "absolute", left: 0, right: 0, opacity: 0 }]}
        accessibilityElementsHidden
        onTextLayout={(event) => setLong(event.nativeEvent.lines.length > 2)}
      >
        {text}
      </Text>
      <TaggedText selectable mentions={mentions} numberOfLines={expanded ? undefined : 2} style={styles.bio}>
        {text}
      </TaggedText>
      {long && (
        <MotionPressable
          style={{ alignSelf: "flex-start", minHeight: 44, justifyContent: "center" }}
          accessibilityRole="button"
          onPress={() => setExpanded(!expanded)}
        >
          <Text style={{ color: Gallery.accent, fontSize: 13 }}>{expanded ? "Show less" : "Read more"}</Text>
        </MotionPressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bio: { fontSize: 16, lineHeight: 22, color: Gallery.ink },
});
