import { Button, Column, Host, Icon, Row, Text as NativeText } from "@expo/ui";
import {
  font,
  accessibilityAddTraits,
  accessibilityLabel,
  contentShape,
  frame,
  shapes,
} from "@expo/ui/swift-ui/modifiers";
import { useMutation } from "convex/react";
import { useRef, useState } from "react";

import { GroupedCard } from "@/components/grouped-list";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery } from "@/constants/theme";
import { reportError } from "@/lib/observability";
import { useSocialQuery } from "@/lib/social/use-social-query";
import { useSocialSession } from "@/lib/social/use-social-session";
import { dismissToast, showErrorToast, showToast } from "@/lib/ui/toast";

import { api } from "../../../convex/_generated/api";
import { LeaderboardSheet } from "./leaderboard-sheet";
import { SocialGate, SocialState } from "./social-state";

export type LeaderboardVisibility = "off" | "friends" | "global";
export const PARTICIPATION_LABELS = {
  off: "Off",
  friends: "Friends only",
  global: "Friends & Global",
};
const modes = [
  { value: "off", description: "Browse rankings without appearing in them." },
  {
    value: "friends",
    description: "Your connected friends can see your profile and both activity totals.",
  },
  {
    value: "global",
    description: "Anyone browsing Global can see your profile and both activity totals.",
  },
] as const;

export function LeaderboardParticipation({ onDismiss }: { onDismiss: () => void }) {
  const session = useSocialSession();
  const preference = useSocialQuery(api.leaderboards.preference, session.status === "ready" ? {} : "skip", session.key);
  const change = useMutation(api.leaderboards.setPreference);
  const [draft, setDraft] = useState<LeaderboardVisibility>();
  const [phase, setPhase] = useState<"editing" | "saving" | "closing">("editing");
  // Save closes the sheet the way Cancel does. Closing is final, so a late retry can't present it again before the
  // screen unmounts it at the end of the dismissal.
  const moveTo = (next: typeof phase) => setPhase((current) => (current === "closing" ? current : next));
  const saving = useRef(false);
  // Nothing is selected until the saved choice has loaded.
  const value = draft ?? preference.data;
  async function save() {
    if (saving.current || preference.data === undefined || value === undefined) return;
    saving.current = true;
    moveTo("saving");
    try {
      await change({ visibility: value });
      showToast(
        value === "off"
          ? "You’re off both leaderboards."
          : value === "friends"
            ? "Your totals are shared with friends only."
            : "Your totals are shared on Friends & Global.",
      );
      moveTo("closing");
    } catch (cause) {
      reportError(cause, "leaderboard.participation.save");
      moveTo("editing");
      showErrorToast("Couldn’t save participation.", () => void save());
    } finally {
      saving.current = false;
    }
  }
  const pending = phase === "saving";
  return (
    <LeaderboardSheet
      title="Participation"
      presented={phase !== "closing"}
      onClose={() => moveTo("closing")}
      edited={draft !== undefined && draft !== preference.data}
      onDismiss={onDismiss}
      commit={{
        label: "Save",
        busyLabel: "Saving participation…",
        busy: pending,
        disabled: session.status !== "ready" || preference.data === undefined,
        onPress: () => {
          void save();
        },
      }}
    >
      <Text style={{ color: Gallery.muted, fontSize: 15, lineHeight: 22 }}>
        Choose who can see your activity totals.
      </Text>
      {session.status === "ready" ? (
        <>
          <Host matchContents={{ vertical: true }} colorScheme="light" style={{ width: "100%" }}>
            <GroupedCard>
              {modes.map((mode) => (
                <Button
                  key={mode.value}
                  variant="text"
                  disabled={pending || preference.data === undefined}
                  onPress={() => {
                    dismissToast();
                    setDraft(mode.value);
                  }}
                  modifiers={[
                    accessibilityLabel(PARTICIPATION_LABELS[mode.value]),
                    accessibilityAddTraits(value === mode.value ? ["isSelected"] : []),
                    frame({ maxWidth: Infinity, minHeight: 44 }),
                  ]}
                >
                  <Row
                    spacing={12}
                    alignment="center"
                    modifiers={[frame({ maxWidth: Infinity, alignment: "leading" }), contentShape(shapes.rectangle())]}
                  >
                    <Icon
                      name={value === mode.value ? "largecircle.fill.circle" : "circle"}
                      size={20}
                      color={Gallery.accent}
                    />
                    <Column
                      spacing={4}
                      alignment="start"
                      modifiers={[frame({ maxWidth: Infinity, alignment: "leading" })]}
                    >
                      <NativeText
                        textStyle={{ color: Gallery.ink }}
                        modifiers={[
                          font({
                            textStyle: "subheadline",
                            weight: "semibold",
                          }),
                        ]}
                      >
                        {PARTICIPATION_LABELS[mode.value]}
                      </NativeText>
                      <NativeText textStyle={{ color: Gallery.muted }} modifiers={[font({ textStyle: "footnote" })]}>
                        {mode.description}
                      </NativeText>
                    </Column>
                  </Row>
                </Button>
              ))}
            </GroupedCard>
          </Host>
          {preference.loading && <SocialState title="Loading participation…" loading />}
          {preference.error && (
            <SocialState title="Couldn’t load participation." action="Try again" onAction={preference.refresh} />
          )}
        </>
      ) : (
        <SocialGate
          session={session}
          context="leaderboards"
          signedOut={{
            title: "Sign in to join leaderboards.",
            detail: "Choose whether friends or everyone can see your totals.",
          }}
        />
      )}
      <Text style={{ color: Gallery.muted, fontSize: 13, lineHeight: 20 }}>
        Only your name, photo and activity totals are shared. Museum names, visit dates, private notes and the rest of
        your collection stay private.
      </Text>
    </LeaderboardSheet>
  );
}
