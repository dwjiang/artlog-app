import { BottomSheet, Group, Host, RNHostView } from "@expo/ui/swift-ui";
import {
  frame,
  interactiveDismissDisabled,
  presentationBackground,
  presentationDetents,
  presentationDragIndicator,
} from "@expo/ui/swift-ui/modifiers";
import type { ReactNode } from "react";
import { ScrollView, View } from "react-native";

import { CloseButton } from "@/components/sheet-controls";
import { ThemedText as Text } from "@/components/themed-text";
import { ToastLayer } from "@/components/toast";
import { Gallery, PinnedFooterBorder, Spacing } from "@/constants/theme";
import { useFittedSheetHeight } from "@/hooks/use-fitted-sheet";

export function WallSheet({
  title,
  header,
  children,
  footer,
  onDismiss,
  onDismissed,
  presented = true,
  size = "fit",
  grouped = false,
  scrollAll = false,
  dismissDisabled = false,
}: {
  title: string;
  header?: ReactNode;
  children: ReactNode;
  /** Stays pinned below the children, which scroll once the sheet outgrows the screen. */
  footer?: ReactNode;
  onDismiss: () => void;
  /** `fit` sizes the sheet to its header, children and footer; `large` leaves layout and scrolling to the children. */
  size?: "fit" | "large";
  grouped?: boolean;
  /** `presented={false}` animates the sheet out while it stays mounted; `onDismissed` fires once the presentation has fully ended. */
  presented?: boolean;
  onDismissed?: () => void;
  scrollAll?: boolean;
  dismissDisabled?: boolean;
}) {
  const fitted = useFittedSheetHeight({ scrollAll });
  const fit = size === "fit";
  const pinned = !fit || !scrollAll;
  const heading = (
    <View onLayout={fitted.onHeaderLayout}>
      {header ?? (
        <View style={[styles.sheetHeader, grouped && styles.groupedHeader]}>
          <Text variant="section" accessibilityRole="header" style={styles.sheetTitle}>
            {title}
          </Text>
          <CloseButton onPress={onDismiss} />
        </View>
      )}
    </View>
  );
  const actions = footer && (
    <View onLayout={fitted.onFooterLayout} style={pinned && PinnedFooterBorder}>
      {footer}
    </View>
  );
  return (
    <Host style={{ position: "absolute" }} pointerEvents="none">
      <BottomSheet
        isPresented={presented}
        onIsPresentedChange={(value) => {
          if (!value) onDismiss();
        }}
        onDismiss={onDismissed}
      >
        <Group
          modifiers={[
            frame({ maxWidth: Infinity, alignment: "topLeading" }),
            presentationDragIndicator("visible"),
            presentationDetents([!fit ? "large" : fitted.height ? { height: fitted.height } : "medium"]),
            presentationBackground(grouped ? Gallery.groupedBackground : Gallery.paper),
            interactiveDismissDisabled(dismissDisabled),
          ]}
        >
          {/* Presented content needs its own React Native touch and measurement root. */}
          <RNHostView>
            <View style={{ height: fit ? fitted.height : fitted.maxHeight }}>
              {pinned && heading}
              {fit ? (
                <ScrollView
                  accessibilityLabel={title}
                  alwaysBounceVertical={false}
                  keyboardShouldPersistTaps="handled"
                  onContentSizeChange={fitted.onContentSizeChange}
                >
                  {scrollAll && heading}
                  {children}
                  {scrollAll && actions}
                </ScrollView>
              ) : (
                children
              )}
              {pinned && actions}
              <ToastLayer offset={0} />
            </View>
          </RNHostView>
        </Group>
      </BottomSheet>
    </Host>
  );
}

const styles = {
  sheetHeader: {
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 4,
    flexDirection: "row" as const,
    justifyContent: "space-between" as const,
    alignItems: "center" as const,
    borderBottomWidth: 0.5,
    borderColor: Gallery.separator,
  },
  groupedHeader: { paddingHorizontal: Spacing.three, borderBottomWidth: 0 },
  sheetTitle: { flex: 1, color: Gallery.ink },
};
