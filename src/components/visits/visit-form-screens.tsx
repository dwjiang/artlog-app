import { randomUUID } from "expo-crypto";
import { router, useFocusEffect, useLocalSearchParams, useNavigation } from "expo-router";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Keyboard, StyleSheet, View } from "react-native";

import { GalleryButton } from "@/components/collection/gallery-button";
import { ListIcon } from "@/components/list-row";
import { ListSkeleton } from "@/components/loading-skeleton";
import { CancelToolbar, CommitToolbar } from "@/components/sheet-controls";
import { useRichTextInput } from "@/components/social/rich-text-input";
import { ThemedText as Text } from "@/components/themed-text";
import { ToastLayer } from "@/components/toast";
import { Gallery, Spacing } from "@/constants/theme";
import { upsertVisit } from "@/db/repos/visits";
import { useDiscardEditsGuard } from "@/hooks/use-discard-edits-guard";
import { captureOwner, useLocalOwner } from "@/lib/account/owner-store";
import { useVisits } from "@/lib/journal/use-visits";
import { dateFromPicker, museumDayAtMost, validVisitDate, venueTimeZone } from "@/lib/journal/visit-date";
import { useMakeVisit } from "@/lib/journal/visitless-saves";
import { reportError } from "@/lib/observability";
import { showErrorToast, showToast } from "@/lib/ui/toast";
import type { VenueRow } from "@/lib/venue/resolve";
import { useVenue } from "@/lib/venue/use-venue";
import { venueMetadataForIds } from "@/lib/venue/venue-db";
import { venueLocation } from "@/lib/venue/venue-location";
import { calendarDate, LIMITS } from "@/shared/journal/limits";
import { socialErrorMessage } from "@/shared/social/errors";

import { MuseumSearch } from "./museum-search";
import { VisitDatePicker } from "./visit-date-picker";
import { VisitMessage, VisitNoteInput, VisitPage, VisitSymbol, visitStyles as styles } from "./visit-ui";

function VisitFormPage({ children, scrollEnabled }: { children: ReactNode; scrollEnabled?: boolean }) {
  return (
    <>
      <VisitPage style={{ backgroundColor: Gallery.groupedBackground }} scrollEnabled={scrollEnabled}>
        {children}
      </VisitPage>
      {/* These sheets open to full height, so unlike a fitted sheet they reach the home indicator. */}
      <ToastLayer offset={0} />
    </>
  );
}

export function VisitCreateScreen() {
  const owner = useLocalOwner();
  const { savedId, venueId } = useLocalSearchParams<{
    savedId?: string;
    venueId?: string;
  }>();
  return <CreateForm key={`${owner}:${savedId ?? ""}:${venueId ?? ""}`} savedId={savedId} initialVenueId={venueId} />;
}
type CreateMuseum = { status: "loading" } | { status: "searching" } | { status: "chosen"; venue: VenueRow };
type CreateDraft = { museum: CreateMuseum; date: string };

// The device may already be on a later calendar day than the museum.
const withVenue = (draft: CreateDraft, venue: VenueRow, now: number): CreateDraft => ({
  museum: { status: "chosen", venue },
  date: museumDayAtMost(draft.date, venueTimeZone(venue), now),
});

function CreateForm({ savedId, initialVenueId }: { savedId?: string; initialVenueId?: string }) {
  const [now] = useState(Date.now);
  const [draft, setDraft] = useState<CreateDraft>(() => ({
    museum: { status: initialVenueId ? "loading" : "searching" },
    date: dateFromPicker(new Date(now)),
  }));
  const venue = draft.museum.status === "chosen" ? draft.museum.venue : undefined;
  const { date } = draft;
  useEffect(() => {
    if (!initialVenueId) return;
    let active = true;
    void venueMetadataForIds([initialVenueId])
      .then((rows) => {
        const [row] = rows;
        // A museum the person picked, or cleared with Change museum, wins over the one the form opened on.
        if (active && row) {
          setDraft((current) => (current.museum.status === "loading" ? withVenue(current, row, now) : current));
        }
      })
      .catch((cause) => reportError(cause, "visit.venue.load"));
    return () => {
      active = false;
    };
  }, [initialVenueId, now]);
  const [reflection, setReflection] = useState("");
  // A museum or date the person picked; the museum a visit opens on and the days that follow it don't count.
  const [picked, setPicked] = useState(false);
  const [busy, setBusy] = useState(false);
  const leave = useDiscardEditsGuard({ edited: picked || !!reflection.trim(), busy });
  const tagging = useRichTextInput({
    text: reflection,
    onChangeText: setReflection,
    maxLength: LIMITS.note,
    editable: !busy,
    place: { kind: "visit", audience: "private", companionIds: [] },
    docked: true,
  });
  const [error, setError] = useState<string>();
  const submitting = useRef(false);
  const [localId] = useState(randomUUID);
  const timeZone = venue ? venueTimeZone(venue) : Intl.DateTimeFormat().resolvedOptions().timeZone;
  const today = calendarDate(now, timeZone);
  const validDate = validVisitDate(date, timeZone, now);
  function chooseVenue(row: VenueRow) {
    setPicked(true);
    setDraft((current) => withVenue(current, row, now));
  }
  async function save() {
    if (!venue || submitting.current || !validDate) return;
    const session = captureOwner();
    submitting.current = true;
    setBusy(true);
    setError(undefined);
    Keyboard.dismiss();
    try {
      await upsertVisit(
        {
          localId,
          venueId: venue.id,
          venueName: venue.name,
          visitedOn: date,
          timeZone,
          visibility: "private",
          reflection: reflection.trim() || null,
        },
        session.owner,
        savedId,
      );
      if (session.isOwnerCurrent()) {
        showToast(savedId ? "New visit linked. Other photos are unchanged." : "Visit saved.");
        if (savedId) {
          leave(() =>
            router.dismissTo({
              pathname: "/saved/[savedId]",
              params: { savedId, visitId: localId },
            }),
          );
        } else {
          leave();
        }
      }
    } catch (cause) {
      reportError(cause, "visit.create");
      if (session.isOwnerCurrent()) {
        setError(socialErrorMessage(cause) ?? "Your visit could not be saved. Try again.");
      }
    } finally {
      if (session.isOwnerCurrent()) {
        submitting.current = false;
        setBusy(false);
      }
    }
  }
  return (
    <>
      <CancelToolbar disabled={busy} onPress={() => router.back()} />
      <CommitToolbar
        label="Add"
        busyLabel="Adding visit"
        busy={busy}
        disabled={!venue || !validDate}
        onPress={() => {
          void save();
        }}
      />

      <VisitFormPage>
        <Text style={styles.caption}>
          {savedId
            ? "This visit will be linked to your artwork when you save."
            : "You can save a visit without adding artworks."}
        </Text>
        {venue ? (
          <View style={styles.card}>
            <View style={styles.row}>
              <ListIcon name="building.columns" />
              <View style={{ flex: 1 }}>
                <Text style={{ fontWeight: "600" }}>{venue.name}</Text>
                <Text style={styles.caption}>{venueLocation(venue).location}</Text>
              </View>
            </View>
            <View style={form.changeMuseum}>
              <GalleryButton
                label="Change museum"
                icon="chevron.right"
                iconPosition="trailing"
                contentAlignment="leading"
                fullWidth
                disabled={busy}
                onPress={() => setDraft((current) => ({ ...current, museum: { status: "searching" } }))}
              />
            </View>
          </View>
        ) : (
          <MuseumSearch onChoose={chooseVenue} disabled={busy} />
        )}
        <View style={[styles.card, styles.row, form.date]}>
          <VisitSymbol name="calendar" size={20} />
          <View style={{ flex: 1 }}>
            <VisitDatePicker
              value={date}
              latest={today}
              disabled={busy}
              onChange={(value) => {
                setPicked(true);
                setDraft((current) => ({ ...current, date: value }));
              }}
            />
          </View>
        </View>
        {!validDate && (
          <Text accessibilityRole="alert" style={styles.error}>
            Choose today or an earlier date at this museum.
          </Text>
        )}
        <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.heading}>
            Notes
          </Text>
          <VisitNoteInput {...tagging.inputProps} />
          {tagging.suggestions}
        </View>
        <View style={styles.row}>
          <VisitSymbol name="lock" />
          <Text style={[styles.caption, { flex: 1 }]}>Your visit stays private until you share it.</Text>
        </View>
        {error && (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        )}
      </VisitFormPage>
    </>
  );
}

const form = StyleSheet.create({
  changeMuseum: {
    borderTopColor: Gallery.separator,
    borderTopWidth: StyleSheet.hairlineWidth,
    marginBottom: -Spacing.two,
  },
  date: { paddingVertical: Spacing.compact },
});

/** Picks the museum for saves that missed a visit, then files them under its visit for their day. */
export function AddToVisitScreen() {
  const { savedIds, capturedAt, photoIds } = useLocalSearchParams<{
    savedIds?: string;
    capturedAt?: string;
    photoIds?: string;
  }>();
  const navigation = useNavigation();
  const { busy, make } = useMakeVisit({
    onAdded: () => {
      if (navigation.isFocused()) router.back();
    },
  });
  const ids = savedIds?.split(",").filter(Boolean) ?? [];
  const capture =
    capturedAt !== undefined && photoIds !== undefined && Number.isSafeInteger(Number(capturedAt))
      ? { capturedAt: Number(capturedAt), photoIds: photoIds.split(",").filter(Boolean) }
      : undefined;
  return (
    <>
      <CancelToolbar disabled={busy} onPress={() => router.back()} />
      <VisitFormPage>
        <MuseumSearch disabled={busy} onChoose={(row) => make(ids, row.id, capture)} />
      </VisitFormPage>
    </>
  );
}

/** Moves a visit to another museum, keeping its day unless that is still in the future there. */
export function VisitMuseumScreen() {
  const { visitId } = useLocalSearchParams<{ visitId: string }>();
  const { visits, loading, error } = useVisits();
  const visit = visits.find((row) => row.localId === visitId);
  const opening = !visit && loading && !error;
  const { move } = useVenue();
  const [busy, setBusy] = useState(false);
  const active = useRef(true);
  useFocusEffect(
    useCallback(() => {
      active.current = true;
      return () => {
        active.current = false;
      };
    }, []),
  );
  function cancel() {
    active.current = false;
    router.back();
  }
  // Only a pick needs the chooser open; its Retry still moves the visit after the chooser closes.
  const moveTo = async (row: VenueRow) => {
    const session = captureOwner();
    if (!visit || session.owner !== visit.owner) return;
    setBusy(true);
    try {
      await move(visit.localId, {
        venueId: row.id,
        venueName: row.name,
        timeZone: venueTimeZone(row),
      });
      if (active.current && session.isOwnerCurrent()) router.back();
    } catch (cause) {
      reportError(cause, "visit.move.museum");
      if (session.isOwnerCurrent()) showErrorToast("Couldn’t change the museum.", () => void moveTo(row));
    } finally {
      setBusy(false);
    }
  };
  const choose = async (row: VenueRow) => {
    if (!active.current || !visit || busy || captureOwner().owner !== visit.owner) return;
    if (row.id === visit.venueId) {
      router.back();
      return;
    }
    await moveTo(row);
  };
  return (
    <>
      <CancelToolbar onPress={cancel} />
      <VisitFormPage scrollEnabled={!opening}>
        {visit ? (
          <>
            <MuseumSearch
              disabled={busy}
              onChoose={(row) => {
                void choose(row);
              }}
            />
          </>
        ) : opening ? (
          <ListSkeleton label="Loading visit…" rows={3} card />
        ) : (
          <VisitMessage>{error ? "This visit could not load." : "This visit is unavailable."}</VisitMessage>
        )}
      </VisitFormPage>
    </>
  );
}
