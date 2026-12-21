import { Button, Host, Icon, Row, Text } from "@expo/ui";
import {
  accessibilityLabel,
  background,
  buttonStyle,
  contentShape,
  font,
  frame,
  multilineTextAlignment,
  shapes,
} from "@expo/ui/swift-ui/modifiers";
import { Children, Fragment, type ComponentProps, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { ThemedText } from "@/components/themed-text";
import { Gallery, GroupedPanel } from "@/constants/theme";

const tones = {
  blue: Gallery.accent,
  peach: "#97452A",
  mint: Gallery.success,
  lilac: "#503A96",
  butter: Gallery.warning,
  stone: Gallery.ink,
};

export function SettingsGroup({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <View style={{ ...GroupedPanel, paddingHorizontal: 16, paddingVertical: 4 }}>
      {title && (
        <ThemedText
          variant="section"
          accessibilityRole="header"
          style={{ paddingTop: 12, paddingBottom: 8, fontSize: 21 }}
        >
          {title}
        </ThemedText>
      )}
      {Children.toArray(children).map((row, index) => (
        <Fragment key={index}>
          {index > 0 && <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: Gallery.separator }} />}
          {row}
        </Fragment>
      ))}
    </View>
  );
}

export function SettingsRow({
  label,
  icon,
  tone = "blue",
  external = false,
  onPress,
}: {
  label: string;
  icon: ComponentProps<typeof Icon>["name"];
  tone?: keyof typeof tones;
  external?: boolean;
  onPress: () => void;
}) {
  return (
    <Host matchContents={{ vertical: true }} colorScheme="light" ignoreSafeArea="all" style={{ width: "100%" }}>
      <Button
        variant="text"
        onPress={onPress}
        modifiers={[buttonStyle("plain"), accessibilityLabel(label), frame({ maxWidth: Infinity })]}
      >
        <Row
          spacing={13}
          alignment="center"
          modifiers={[frame({ maxWidth: Infinity, minHeight: 54 }), contentShape(shapes.rectangle())]}
        >
          <Icon
            name={icon}
            size={19}
            color={tones[tone]}
            modifiers={[
              frame({ width: 33, height: 33 }),
              background(Gallery.pastels[tone].ground, shapes.roundedRectangle({ cornerRadius: 10 })),
            ]}
          />
          <Text
            textStyle={{ color: Gallery.ink }}
            modifiers={[
              font({ textStyle: "body" }),
              multilineTextAlignment("leading"),
              frame({ maxWidth: Infinity, alignment: "leading" }),
            ]}
          >
            {label}
          </Text>
          <Icon name={external ? "arrow.up.right" : "chevron.right"} size={13} color={Gallery.muted} />
        </Row>
      </Button>
    </Host>
  );
}
