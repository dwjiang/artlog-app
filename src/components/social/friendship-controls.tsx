import { Host, Icon, Row, Text as NativeText } from "@expo/ui";
import { Menu, Button } from "@expo/ui/swift-ui";
import {
  accessibilityLabel,
  accessibilityValue,
  buttonStyle,
  contentShape,
  disabled,
  font,
  frame,
  shapes,
} from "@expo/ui/swift-ui/modifiers";
import { router } from "expo-router";
import type { ComponentProps } from "react";
import { Alert, StyleSheet, View, useWindowDimensions } from "react-native";

import { TabActions } from "@/components/collection/collection-tabs";
import { GalleryButton } from "@/components/collection/gallery-button";
import { GalleryIconButton } from "@/components/collection/gallery-icon-button";
import { ButtonGhost, LoadingSkeleton } from "@/components/loading-skeleton";
import { NativeLoadingRing } from "@/components/native-loading-ring";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, Radius, Spacing } from "@/constants/theme";
import { useSymbolBounce } from "@/hooks/use-symbol-bounce";
import { signInRoute } from "@/lib/account/sign-in-context";
import { friendshipActions } from "@/lib/social/presentation";
import { needsToJoin } from "@/lib/social/social-status";
import type { FriendshipAction, PublicProfile } from "@/lib/social/types";
import { useFriendship, type RelationshipSource } from "@/lib/social/use-friendship";
import type { SocialSession } from "@/lib/social/use-social-session";

type CompactFriendshipProps = {
  onChanged?: () => void;
  profileId: PublicProfile["profileId"];
  session: SocialSession;
  friend?: boolean;
  relationship?: RelationshipSource;
  /** Fills a card's width instead of sitting at the end of a row. */
  fullWidth?: boolean;
  /** Offers Ignore beside Accept on an incoming request. */
  declinable?: boolean;
};

/**
 * A row the caller already knows is a friend renders without its own
 * relationship subscription, so the Friends list does not open one query per person.
 */
export function CompactFriendshipControls({ friend = false, ...props }: CompactFriendshipProps) {
  const { profileId, session, fullWidth } = props;
  if (profileId === session.profileId) return <Text style={styles.friends}>You</Text>;
  if (friend) return <Text style={styles.friends}>Friends</Text>;
  if (needsToJoin(session.status)) {
    return (
      <GalleryButton
        label="Add"
        variant="outlined"
        fullWidth={fullWidth || undefined}
        onPress={() => router.push(session.status === "signed-out" ? signInRoute("friends") : "/create-profile")}
      />
    );
  }
  if (session.status !== "ready") return null;
  return <CompactFriendshipAction {...props} />;
}

function CompactFriendshipAction({
  profileId,
  session,
  relationship,
  onChanged,
  fullWidth = false,
  declinable = false,
}: Omit<CompactFriendshipProps, "friend">) {
  const { state, pending, confirmations, error, act, refresh } = useFriendship(profileId, session, relationship);
  const { fontScale } = useWindowDimensions();
  const allowed = state ? friendshipActions(state, session.profileId!) : [];
  // A row shows one answer; a blocked or loading row keeps a disabled Add in its place.
  const action = allowed.find((next) => next !== "decline") ?? "request";
  const run = (next: FriendshipAction) => {
    void act(next).then((changed) => {
      if (changed) onChanged?.();
    });
  };
  return (
    <View style={fullWidth ? styles.card : fontScale < 1.5 && styles.inline}>
      {state?.state === "accepted" ? (
        <Text style={styles.friends}>Friends</Text>
      ) : (
        <View style={styles.actions}>
          <RequestButtons
            add={{ label: "Add", variant: "outlined" }}
            action={action}
            pending={pending}
            confirmations={confirmations}
            disabled={!allowed.includes(action)}
            declinable={declinable}
            fullWidth={fullWidth}
            onAction={run}
          />
        </View>
      )}
      {error && <GalleryButton label="Retry" onPress={refresh} />}
    </View>
  );
}

/** The one answer a friend request leaves open to the viewer, with Ignore beside Accept when `declinable`. */
function RequestButtons({
  add,
  action,
  pending,
  confirmations,
  disabled = false,
  declinable,
  onAction,
  ...button
}: Pick<ComponentProps<typeof GalleryButton>, "disabled" | "fullWidth" | "size"> & {
  /** How Add looks; Accept and Requested are the same everywhere. */
  add: Pick<ComponentProps<typeof GalleryButton>, "label" | "icon" | "variant">;
  action: FriendshipAction;
  pending?: FriendshipAction;
  confirmations: number;
  declinable: boolean;
  onAction: (action: FriendshipAction) => void;
}) {
  const bounce = useSymbolBounce(confirmations);
  const busy = pending !== undefined;
  const look =
    action === "accept"
      ? ({ label: "Accept", variant: "filled" } as const)
      : action === "cancel"
        ? ({ label: "Requested", icon: "checkmark", variant: "outlined" } as const)
        : add;
  return (
    <>
      <GalleryButton
        {...button}
        {...look}
        iconModifiers={bounce}
        busy={pending === action}
        disabled={busy || disabled}
        onPress={() => onAction(action)}
      />
      {action === "accept" && declinable && (
        <GalleryIconButton
          label="Ignore request"
          icon="xmark"
          tone="muted"
          size={13}
          busy={pending === "decline"}
          disabled={busy}
          onPress={() => onAction("decline")}
        />
      )}
    </>
  );
}

function FriendsMenu({
  removing,
  onRemove,
  checkmark,
}: {
  removing: boolean;
  onRemove: () => void;
  checkmark: ComponentProps<typeof Icon>["modifiers"];
}) {
  const { fontScale } = useWindowDimensions();
  const expand = fontScale >= 1.5;
  return (
    <Host
      key={fontScale}
      matchContents={expand ? { vertical: true } : true}
      ignoreSafeArea="all"
      colorScheme="light"
      style={{
        minWidth: 44,
        minHeight: 44,
        ...(expand && { width: "100%" }),
        borderWidth: 1,
        borderColor: Gallery.accentBorder,
        borderRadius: Radius.full,
      }}
    >
      <Menu
        modifiers={[
          accessibilityLabel("Friends"),
          accessibilityValue(removing ? "In progress" : ""),
          buttonStyle("plain"),
          disabled(removing),
        ]}
        label={
          <Row
            spacing={Spacing.two}
            alignment="center"
            style={{ paddingHorizontal: Spacing.three }}
            modifiers={[
              frame({ minHeight: 44, ...(expand && { maxWidth: Infinity }) }),
              contentShape(shapes.rectangle()),
            ]}
          >
            {removing ? (
              <NativeLoadingRing label="Removing friend" color={Gallery.ink} />
            ) : (
              <Icon
                name="checkmark"
                size={17}
                color={Gallery.ink}
                modifiers={[frame({ width: 24 }), ...(checkmark ?? [])]}
              />
            )}
            <NativeText textStyle={{ color: Gallery.ink }} modifiers={[font({ textStyle: "callout" })]}>
              Friends
            </NativeText>
            <Icon name="chevron.down" size={12} color={Gallery.ink} />
          </Row>
        }
      >
        <Button label="Remove Friend…" role="destructive" onPress={onRemove} />
      </Menu>
    </Host>
  );
}

/**
 * The friendship with a profile's owner, as the actions beside the profile's Wall/Visits switch. A blocked profile has
 * no switch, so its Unblock takes the full width.
 */
export function FriendshipControls({
  profileId,
  session,
  unblocking = false,
  onUnblock,
}: {
  profileId: PublicProfile["profileId"];
  session: SocialSession;
  unblocking?: boolean;
  /** Replaces the friendship actions while the viewer blocks this profile; gets the block revision shown here. */
  onUnblock: (blockRevision: number) => void;
}) {
  const { state, pending, confirmations, error, act, refresh } = useFriendship(profileId, session);
  const bounce = useSymbolBounce(confirmations);
  const busy = pending !== undefined;
  const ready = session.status === "ready";
  const requestButtons = (action: FriendshipAction, onAction: (action: FriendshipAction) => void) => (
    <RequestButtons
      add={{ label: "Add Friend", icon: "plus", variant: "filled" }}
      action={action}
      pending={pending}
      confirmations={confirmations}
      declinable
      size="compact"
      onAction={onAction}
    />
  );
  const loading = (
    <LoadingSkeleton label="Loading friendship…">
      <ButtonGhost />
    </LoadingSkeleton>
  );
  const action =
    session.status === "signed-out" || session.status === "profile-required" ? (
      requestButtons("request", () =>
        router.push(session.status === "signed-out" ? signInRoute("friends") : "/create-profile"),
      )
    ) : !ready ? (
      session.status === "loading" && loading
    ) : state?.state === "accepted" ? (
      <FriendsMenu
        checkmark={bounce}
        removing={pending === "remove"}
        onRemove={() => {
          if (!busy) {
            Alert.alert(
              "Remove this friend?",
              "You will no longer see each other’s friends-only activity. Public walls remain visible.",
              [
                { text: "Cancel", style: "cancel" },
                {
                  text: "Remove Friend",
                  style: "destructive",
                  onPress: () => {
                    void act("remove");
                  },
                },
              ],
            );
          }
        }}
      />
    ) : state ? (
      requestButtons(friendshipActions(state, session.profileId!)[0], (next) => void act(next))
    ) : (
      !error && loading
    );
  return (
    <>
      {state?.blocked ? (
        <GalleryButton
          label="Unblock"
          variant="outlined"
          tone="ink"
          fullWidth
          busy={unblocking}
          onPress={() => onUnblock(state.blockRevision)}
        />
      ) : (
        action && <TabActions>{action}</TabActions>
      )}
      {error && (
        <View style={styles.error}>
          <Text selectable accessibilityRole="alert" variant="secondary" style={{ color: Gallery.muted }}>
            {error}
          </Text>
          <GalleryButton label="Refresh friendship" disabled={busy} onPress={refresh} />
        </View>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  friends: { color: Gallery.muted, fontSize: 13 },
  card: { alignItems: "center" },
  error: { width: "100%", gap: Spacing.two },
  inline: { maxWidth: 150, alignItems: "flex-end" },
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", alignSelf: "stretch" },
});
