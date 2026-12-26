import type { ComponentProps, ReactNode } from "react";
import { View } from "react-native";

import { WallSheet } from "@/components/collection/wall-sheet";
import { EditBar } from "@/components/sheet-controls";
import { PanelLayout, Spacing } from "@/constants/theme";
import { confirmDiscardEdits } from "@/hooks/use-discard-edits-guard";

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
  return (
    <WallSheet
      title={title}
      grouped
      presented={presented}
      onDismiss={onClose}
      onDismissed={onDismiss}
      dismissDisabled={edited || busy}
      header={
        <View style={{ paddingHorizontal: 20, paddingTop: 16 }}>
          <EditBar
            title={title}
            cancelDisabled={busy}
            onCancel={() => (edited ? confirmDiscardEdits(onClose) : onClose())}
            commit={commit}
          />
        </View>
      }
    >
      <View style={{ ...PanelLayout, paddingVertical: Spacing.content }}>{children}</View>
    </WallSheet>
  );
}
