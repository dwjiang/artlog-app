import { Button, Host, Icon } from "@expo/ui";
import { accessibilityLabel, accessibilityValue, contentShape, frame, shapes, tint } from "@expo/ui/swift-ui/modifiers";
import type { ComponentProps } from "react";

import { NativeLoadingRing } from "@/components/native-loading-ring";
import { Gallery } from "@/constants/theme";
import { useBusyAnnouncement } from "@/hooks/use-busy-announcement";

export function GalleryIconButton({
  label,
  value = "",
  icon,
  onPress,
  disabled = false,
  busy = false,
  tone = "ink",
  size = 21,
  iconModifiers = [],
}: {
  label: string;
  value?: string;
  icon: ComponentProps<typeof Icon>["name"];
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  tone?: "accent" | "ink" | "muted" | "surface";
  size?: number;
  iconModifiers?: ComponentProps<typeof Icon>["modifiers"];
}) {
  useBusyAnnouncement(busy, label);
  const color = Gallery[tone];
  return (
    // The enclosing screen handles insets: a native safe area overlapping the host, as at the top of a screen, would
    // lay the button out off the 44 pt frame its icon draws in.
    <Host colorScheme="light" ignoreSafeArea="all" style={{ width: 44, height: 44 }}>
      <Button
        variant="text"
        onPress={onPress}
        disabled={disabled || busy}
        modifiers={[
          accessibilityLabel(label),
          accessibilityValue(busy ? "In progress" : value),
          frame({ width: 44, height: 44 }),
          tint(color),
        ]}
      >
        {busy ? (
          <NativeLoadingRing label={`${label} in progress`} color={color} />
        ) : (
          <Icon
            name={icon}
            size={size}
            color={color}
            modifiers={[frame({ width: 44, height: 44 }), contentShape(shapes.rectangle()), ...iconModifiers]}
          />
        )}
      </Button>
    </Host>
  );
}
