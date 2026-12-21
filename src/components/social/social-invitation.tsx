import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { EmptyActions, EmptyState, EmptySymbol, type EmptyAction } from "@/components/empty-state";
import { EmptyFriends } from "@/components/empty-state-art";
import { GroupedPanel, Spacing } from "@/constants/theme";

export function SocialPanel({
  title,
  detail,
  icon,
  children,
}: {
  title: string;
  detail?: string;
  icon: string;
  children?: ReactNode;
}) {
  return (
    <View style={styles.inset}>
      <View style={styles.panel}>
        <EmptyState
          title={title}
          detail={detail}
          visual={<EmptySymbol name={icon} size={88} tone="accent" />}
          inset={false}
          compactTitle
        >
          {children}
        </EmptyState>
      </View>
    </View>
  );
}

export function SocialInvitation({
  title,
  detail,
  card = false,
  action,
  secondaryAction,
  children,
}: {
  title: string;
  detail: string;
  card?: boolean;
  action?: EmptyAction;
  secondaryAction?: EmptyAction;
  children?: ReactNode;
}) {
  const actions = children ?? <EmptyActions action={action} secondaryAction={secondaryAction} />;
  return card ? (
    <SocialPanel title={title} detail={detail} icon="person.2">
      {actions}
    </SocialPanel>
  ) : (
    <EmptyState title={title} detail={detail} visual={<EmptyFriends />}>
      {actions}
    </EmptyState>
  );
}

const styles = StyleSheet.create({
  inset: { paddingHorizontal: Spacing.three, paddingBottom: Spacing.four },
  panel: {
    ...GroupedPanel,
    paddingTop: Spacing.five,
    paddingBottom: Spacing.four,
    width: "100%",
    maxWidth: 520,
    alignSelf: "center",
  },
});
