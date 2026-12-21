import { BottomSheet, Group, Host, RNHostView } from "@expo/ui/swift-ui";
import {
  frame,
  interactiveDismissDisabled,
  presentationBackground,
  presentationDetents,
  presentationDragIndicator,
} from "@expo/ui/swift-ui/modifiers";
import type { ComponentProps, ReactNode } from "react";
import { ScrollView, View } from "react-native";

import { EditBar } from "@/components/sheet-controls";
import { ToastLayer } from "@/components/toast";
import { Gallery, PanelLayout, Spacing } from "@/constants/theme";
import { confirmDiscardEdits } from "@/hooks/use-discard-edits-guard";
import { useFittedSheetHeight } from "@/hooks/use-fitted-sheet";

/**
 * A leaderboard setting edited in a sheet: Cancel and `commit` in its bar over the scrolling choices. Cancel and a
 * swipe call `onClose`; the owner closes the sheet, after a commit too, by setting `presented` to false, and
 * `onDismiss` fires once it has gone. While `edited` or the commit is busy, the sheet can't be swiped away, since
 * SwiftUI can't ask on a swipe; Cancel asks before discarding.
 */
export function LeaderboardSheet({
  title,
  children,
  presented,
  onClose,
  onDismiss,
  commit,
  edited = false,
}: {
  title: string;
  children: ReactNode;
  presented: boolean;
  onClose: () => void;
  onDismiss: () => void;
  commit: ComponentProps<typeof EditBar>["commit"];
  edited?: boolean;
}) {
  const busy = !!commit.busy;
  const fitted = useFittedSheetHeight();
  return (
    <Host style={{ position: "absolute" }} pointerEvents="none">
      <BottomSheet
        isPresented={presented}
        onIsPresentedChange={(value) => {
          if (!value) onClose();
        }}
        onDismiss={onDismiss}
      >
        <Group
          modifiers={[
            frame({ maxWidth: Infinity, alignment: "topLeading" }),
            presentationDetents([fitted.height ? { height: fitted.height } : "medium"]),
            presentationDragIndicator("visible"),
            presentationBackground(Gallery.groupedBackground),
            interactiveDismissDisabled(edited || busy),
          ]}
        >
          <RNHostView>
            <View style={{ height: fitted.height }}>
              <View onLayout={fitted.onHeaderLayout} style={{ paddingHorizontal: 20, paddingTop: 16 }}>
                <EditBar
                  title={title}
                  cancelDisabled={busy}
                  onCancel={() => (edited ? confirmDiscardEdits(onClose) : onClose())}
                  commit={commit}
                />
              </View>
              <ScrollView
                alwaysBounceVertical={false}
                onContentSizeChange={fitted.onContentSizeChange}
                contentContainerStyle={{ ...PanelLayout, paddingVertical: Spacing.content }}
              >
                {children}
              </ScrollView>
              <ToastLayer offset={0} />
            </View>
          </RNHostView>
        </Group>
      </BottomSheet>
    </Host>
  );
}
