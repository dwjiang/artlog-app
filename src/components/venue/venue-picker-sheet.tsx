import * as Location from "expo-location";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Linking, StyleSheet, View, useWindowDimensions, type TextInputInstance } from "react-native";

import { ActionStack } from "@/components/action-stack";
import { GalleryButton } from "@/components/collection/gallery-button";
import { EmptyState } from "@/components/empty-state";
import { EmptyMap } from "@/components/empty-state-art";
import { ListIcon, ListRow, ListSection } from "@/components/list-row";
import { LoadingRing } from "@/components/loading-ring";
import { ListSkeleton } from "@/components/loading-skeleton";
import { SafeAreaScrollView } from "@/components/safe-area-scroll";
import { SearchField } from "@/components/search-field";
import { ThemedText } from "@/components/themed-text";
import { Gallery, PinnedFooterBorder, Spacing } from "@/constants/theme";
import { useFittedFormSheetStyle } from "@/hooks/use-fitted-sheet";
import { museumDay } from "@/lib/journal/visit-date";
import { reportError } from "@/lib/observability";
import { deviceMeasurementUnits, type MeasurementUnits } from "@/lib/settings/measurement-units";
import { useMeasurementUnits } from "@/lib/settings/use-measurement-units";
import { playErrorHaptic } from "@/lib/ui/haptics";
import { formatDistance } from "@/lib/venue/resolve";
import { confirmVisitStarted } from "@/lib/venue/use-start-visit";
import { useVenue, type VenueView } from "@/lib/venue/use-venue";
import { shownVenueSearch, useVenueSearch, type VenueSearchAnswer } from "@/lib/venue/use-venue-search";
import { venueOptionKey, type VenueOption } from "@/lib/venue/venue-reducer";
import { LIMITS } from "@/shared/journal/limits";
import { socialErrorMessage } from "@/shared/social/errors";

import { MuseumMap, useOptionCoordinates } from "./museum-map";
import { MuseumSearchResults, museumSearchEmptyDetail, museumSearchFailure } from "./museum-search-results";

function optionDistance(option: VenueOption, units: MeasurementUnits | undefined): string | undefined {
  return (units && formatDistance(option.distanceM ?? Number.NaN, units)) || undefined;
}

function optionCategory(option: VenueOption): string | undefined {
  return option.kind === "poi" && option.category !== "unknown" ? option.category : undefined;
}

/** Why the sheet lists no museum nearby; a failed fix never claims that none are near. */
function nearbyEmptyTitle({ status, failure }: Pick<VenueView, "status" | "failure">): string {
  if (status === "denied") return "Location access is off.";
  switch (failure) {
    case "location":
      return "Couldn’t find your location.";
    case "lookup":
      return "Couldn’t check for nearby museums.";
    default:
      return "No nearby museums found.";
  }
}

/**
 * One sheet for the venue pill, the open visit's Change Museum, Start visit and the location prompt. `mode=change` offers
 * to keep the open visit rather than leave the museum; a museum chosen from the prompt (`mode=choose`) or after Start
 * visit (`mode=start`) starts a visit there, ending one paused elsewhere. Only the prompt takes a swipe away as "Not here".
 */
export function VenuePickerSheet() {
  const router = useRouter();
  const view = useVenue();
  const { mode } = useLocalSearchParams<{ mode?: "choose" | "start" | "change" }>();
  return (
    <ChooserSheet
      view={view}
      starts={mode === "choose" || mode === "start"}
      prompted={mode === "choose"}
      keepVisit={mode === "change" && view.visit ? () => router.back() : undefined}
    />
  );
}

function ChooserSheet({
  view,
  starts,
  prompted,
  keepVisit,
}: {
  view: VenueView;
  starts: boolean;
  prompted: boolean;
  keepVisit?: () => void;
}) {
  const { units, failed: unitsFailed } = useMeasurementUnits();
  const displayUnits = units ?? (unitsFailed ? deviceMeasurementUnits() : undefined);
  const router = useRouter();
  const { fontScale } = useWindowDimensions();
  const sheetStyle = [styles.groupedContainer, useFittedFormSheetStyle()];
  const { status, options, confirm, dismiss, declinePrompt, resolve, fix, visit, startVisit } = view;
  // Starting a visit asks on a map with the nearest museum selected; the mode is fixed when the sheet opens.
  const [picking] = useState(() => starts && view.options.length > 0);
  const [selectedKey, setSelectedKey] = useState<string | undefined>(
    () => view.options[0] && venueOptionKey(view.options[0]),
  );
  const coordinates = useOptionCoordinates(picking ? options : []);
  const [location, requestLocation] = Location.useForegroundPermissions();
  const [query, setQuery] = useState("");
  // The fitted sheet resizes to its content, so the last matches, or the nearby list (or map) before the first answer,
  // stay up while the next query is searched rather than collapsing to a spinner and back on every keystroke.
  const { search, retry } = useVenueSearch(query, 200, { near: fix });
  const results = shownVenueSearch(search);
  const [busy, setBusy] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const searchInput = useRef<TextInputInstance>(null);
  const pending = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => pending.current?.abort(), []);
  const answered = useRef(false);
  // Swiping the location prompt away declines it like "Continue without a museum", so it does not reopen here.
  useEffect(
    () => () => {
      if (prompted && !answered.current) declinePrompt();
    },
    [prompted, declinePrompt],
  );
  // Settings lists location only once iOS has asked, and Allow Once lapses when Artlog quits, so iOS asks here, straight
  // away: a custom ask beside "Continue without a museum" would be a skippable pre-prompt, which 5.1.1(iv) rejects.
  const asked = useRef(false);
  const asking = status === "denied" && location?.canAskAgain !== false && !failure;
  useEffect(() => {
    if (status !== "denied" || !location?.canAskAgain || asked.current) return;
    asked.current = true;
    void requestLocation()
      .then((answer) => (answer.granted ? resolve() : undefined))
      .catch((cause: unknown) => {
        reportError(cause, "venue.request-location", { level: "warning" });
        setFailure("Could not ask for location.");
      });
  }, [status, location, requestLocation, resolve]);

  async function choose(option: VenueOption) {
    if (pending.current) return;
    const request = new AbortController();
    pending.current = request;
    setBusy(venueOptionKey(option));
    setFailure(undefined);
    let starting = false;
    try {
      const venueId = await confirm(option, request.signal);
      if (request.signal.aborted) return;
      if (venueId) setSelectedKey(venueId);
      if (starts && venueId) {
        starting = true;
        const started = await startVisit(venueId, {
          signal: request.signal,
          replaceVisitLocalId: visit?.localId,
        });
        if (request.signal.aborted) return;
        if (started.localId !== visit?.localId) confirmVisitStarted();
      }
      answered.current = true;
      router.back();
    } catch (cause) {
      if (!request.signal.aborted) reportError(cause, starting ? "visit.start" : "venue.confirm");
      if (!request.signal.aborted) {
        playErrorHaptic();
        setFailure(
          starting
            ? "Couldn’t start the visit. Try again."
            : (socialErrorMessage(cause) ?? "Could not confirm the venue. Try again."),
        );
      }
    } finally {
      if (!request.signal.aborted) setBusy(undefined);
      if (pending.current === request) pending.current = undefined;
    }
  }

  function notHere() {
    pending.current?.abort();
    answered.current = true;
    dismiss();
    router.back();
  }

  const searchField = (
    <SearchField
      inputRef={searchInput}
      value={query}
      label="Search museums"
      placeholder="Museum or city"
      showLabel={false}
      maxLength={LIMITS.searchMax}
      onChange={setQuery}
      onClear={() => setQuery("")}
    />
  );
  // An earlier query's empty answer or failure gives way to the searching skeleton until the new query answers.
  const searching = !results && search?.status === "pending" && !!search.previous;
  const matches = results ? (
    <SearchMatches
      results={results}
      busy={busy}
      onRetry={retry}
      onChoose={(option) => {
        void choose(option);
      }}
    />
  ) : (
    searching && <ListSkeleton label="Searching museums…" rows={3} card />
  );
  const emptyDetail = keepVisit
    ? "Search by museum or city, or keep your current visit."
    : "Search by museum or city. You can also keep scanning without a museum.";
  // Before the first fix nothing has been looked up yet, so the sheet waits rather than say none are nearby.
  const locating = status === "idle" || status === "locating" || asking;
  const nearbyEmpty = !results && !searching && !locating && options.length === 0;
  const endsVisit = starts && visit ? `Your visit to ${visit.venueName} ends when a new one starts.` : undefined;
  const leaveButton = (
    <GalleryButton
      label={keepVisit ? "Keep current visit" : "Continue without a museum"}
      fullWidth
      onPress={keepVisit ?? notHere}
    />
  );
  if (picking) {
    // A new fix can drop the selected museum from the list; the nearest one is selected again, as when the sheet opened.
    const selected = options.find((option) => venueOptionKey(option) === selectedKey) ?? options[0];
    const selectedOptionKey = selected && venueOptionKey(selected);
    const pins = options.flatMap((option) => {
      const key = venueOptionKey(option);
      const coordinate = coordinates.get(key);
      return coordinate ? [{ key, name: option.name, ...coordinate }] : [];
    });
    const center = fix ?? pins[0];
    // Large text would leave the pinned actions little room to list museums above them.
    const pinned = fontScale <= 1.4;
    const actions = (
      <>
        {failure && (
          <ThemedText selectable themeColor="error" accessibilityRole="alert">
            {failure}
          </ThemedText>
        )}
        <ActionStack
          textActions={
            // Stays live while a confirmation is pending: it cancels that confirmation, like the list's exit does.
            <GalleryButton label="Not at a museum" fullWidth onPress={notHere} />
          }
        >
          <GalleryButton
            label="Start visit"
            variant="filled"
            fullWidth
            disabled={!selected || !!results || searching}
            busy={!!busy}
            busyLabel="Starting…"
            onPress={() => {
              if (selected) void choose(selected);
            }}
          />
        </ActionStack>
      </>
    );
    // react-native-screens stretches a scroll view directly under the sheet, or first along its first-subview path, to
    // the whole sheet, under the pinned actions. The unflattened wrapper and empty first view keep this one off both.
    return (
      <View collapsable={false} style={sheetStyle}>
        <View collapsable={false} />
        <SafeAreaScrollView
          accessibilityLabel="Nearby museums"
          style={styles.pickerScroll}
          keyboardShouldPersistTaps="handled"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={[styles.content, pinned && styles.pinnedContent]}
          bounces={false}
        >
          <ThemedText type="title" accessibilityRole="header">
            Start a visit?
          </ThemedText>
          <ThemedText themeColor="textSecondary">
            {options.length > 1
              ? "More than one museum is within a short walk."
              : "The nearest museum is a short walk away."}
            {endsVisit && ` ${endsVisit}`}
          </ThemedText>
          {searchField}
          {results || searching ? (
            matches
          ) : (
            <>
              {center && (
                <MuseumMap center={center} pins={pins} selectedKey={selectedOptionKey} onSelect={setSelectedKey} />
              )}
              <ListSection>
                {options.map((option, index) => {
                  const key = venueOptionKey(option);
                  return (
                    <ListRow
                      key={key}
                      first={index === 0}
                      last={index === options.length - 1}
                      title={option.name}
                      subtitle={optionCategory(option)}
                      detail={optionDistance(option, displayUnits)}
                      leading={<ListIcon name="building.columns" />}
                      accessory="check"
                      accessibilityRole="radio"
                      selected={key === selectedOptionKey}
                      disabled={!!busy}
                      onPress={() => setSelectedKey(key)}
                    />
                  );
                })}
              </ListSection>
            </>
          )}
          {!pinned && actions}
        </SafeAreaScrollView>
        {pinned && <View style={styles.pickerFooter}>{actions}</View>}
      </View>
    );
  }
  return (
    <SafeAreaScrollView
      style={sheetStyle}
      keyboardShouldPersistTaps="handled"
      contentInsetAdjustmentBehavior="automatic"
      bounces={false}
      contentContainerStyle={styles.content}
    >
      <ThemedText type="title" accessibilityRole="header">
        Choose museum
      </ThemedText>
      {endsVisit && <ThemedText themeColor="textSecondary">{endsVisit}</ThemedText>}
      {searchField}
      {results || searching ? (
        matches
      ) : locating ? (
        <LoadingRing accessibilityLabel="Locating your museum" />
      ) : options.length === 0 ? (
        <EmptyState
          inset={false}
          title={nearbyEmptyTitle(view)}
          detail={
            status !== "denied" ? emptyDetail : `Allow location in Settings to find nearby museums. ${emptyDetail}`
          }
          visual={<EmptyMap />}
        >
          <ActionStack
            textActions={
              <>
                {status === "denied" && (
                  <GalleryButton
                    label="Open Settings"
                    fullWidth
                    onPress={() => {
                      void Linking.openSettings().catch((cause) => {
                        reportError(cause, "venue.open-settings", {
                          level: "warning",
                        });
                        setFailure("Could not open Settings.");
                      });
                    }}
                  />
                )}
                {leaveButton}
              </>
            }
          >
            <GalleryButton
              label="Search museums"
              variant="filled"
              fullWidth
              onPress={() => searchInput.current?.focus()}
            />
          </ActionStack>
        </EmptyState>
      ) : (
        <ListSection title="Nearby">
          {options.map((option, index) => (
            <ListRow
              key={venueOptionKey(option)}
              first={index === 0}
              last={index === options.length - 1}
              title={option.name}
              subtitle={optionCategory(option)}
              detail={optionDistance(option, displayUnits)}
              leading={<ListIcon name="building.columns" />}
              accessory="chevron"
              busy={busy === venueOptionKey(option)}
              disabled={!!busy}
              onPress={() => {
                void choose(option);
              }}
            />
          ))}
        </ListSection>
      )}
      {failure && (
        <ThemedText selectable themeColor="error" accessibilityRole="alert">
          {failure}
        </ThemedText>
      )}
      {!nearbyEmpty && leaveButton}
    </SafeAreaScrollView>
  );
}

/** The search answer shown; a museum or place chosen here is picked by hand, so it stands for the museum's day. */
function SearchMatches({
  results,
  busy,
  onRetry,
  onChoose,
}: {
  results: VenueSearchAnswer;
  busy?: string;
  onRetry: () => void;
  onChoose: (option: VenueOption) => void;
}) {
  if (results.status === "failed") {
    return (
      <View style={styles.failure}>
        <ThemedText themeColor="error" accessibilityRole="alert">
          {museumSearchFailure(results.failed)}
        </ThemedText>
        <GalleryButton label="Try again" fullWidth onPress={onRetry} />
      </View>
    );
  }
  if (results.rows.length === 0 && results.places.length === 0) {
    return (
      <EmptyState
        inset={false}
        title="No museums found."
        detail={museumSearchEmptyDetail(results.query)}
        visual={<EmptyMap />}
      />
    );
  }
  return (
    <MuseumSearchResults
      query={results.query}
      search={results}
      busyKey={busy}
      disabled={!!busy}
      onChooseVenue={(row) =>
        onChoose({ kind: "seeded", venueId: row.id, name: row.name, manual: museumDay(row, Date.now()) })
      }
      onChoosePlace={onChoose}
    />
  );
}

const styles = StyleSheet.create({
  groupedContainer: { backgroundColor: Gallery.groupedBackground },
  content: { padding: Spacing.content, paddingTop: Spacing.four, gap: Spacing.three },
  pickerScroll: { flexGrow: 0 },
  failure: { gap: Spacing.two },
  pinnedContent: { paddingBottom: 0 },
  pickerFooter: {
    padding: Spacing.content,
    paddingTop: Spacing.three,
    gap: Spacing.three,
    ...PinnedFooterBorder,
  },
});
