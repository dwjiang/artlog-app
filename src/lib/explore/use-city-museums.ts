import { useEffect, useState } from "react";

import { useLocalOwner } from "@/lib/account/owner-store";
import { reportError } from "@/lib/observability";
import { useBatchedSocialQuery, useSocialQuery } from "@/lib/social/use-social-query";
import { refreshVenueTableInBackground } from "@/lib/venue/refresh";
import { museumsInRegion, onVenueMetadataChange, type RegionMuseum } from "@/lib/venue/venue-db";

import { api } from "../../../convex/_generated/api";
import { inBatches } from "./in-batches";

type TableRead = { cityId: string; museums: RegionMuseum[] };

const NO_MUSEUMS: RegionMuseum[] = [];
// `exhibitions.discoverableMuseumIds` checks at most this many museums at a time.
const CHECK_BATCH = 100;

/**
 * The museums of one table read that the server says Explore may show. A region that fits one check is asked about
 * museum by museum. For a larger one the server names the museums the table's version wrongly lists, and only those the
 * journal wrote, which that version says nothing about, are asked about one by one.
 */
function useListedMuseums(read: TableRead | undefined) {
  const candidates = read?.museums ?? NO_MUSEUMS;
  const large = candidates.length > CHECK_BATCH;
  const changes = useSocialQuery(
    api.exhibitions.unlistedMuseumIds,
    read && large ? { region: read.cityId, since: candidates[0].tableVersion } : "skip",
    "explore",
  );
  // The server can't always tell from the version: the table may be too old, or the server older than this app.
  const checkAll = !large || changes.data === null || !!changes.error;
  const checked = checkAll ? candidates : candidates.filter((museum) => museum.fromJournal);
  const batches = read
    ? inBatches(checked, CHECK_BATCH).map((batch) => ({ region: read.cityId, museumIds: batch.map(({ id }) => id) }))
    : [];
  const visibility = useBatchedSocialQuery(api.exhibitions.discoverableMuseumIds, batches, "explore");
  const allowed = new Set(visibility.data?.flat());
  const unlisted = changes.data && new Set(changes.data);
  return {
    ...visibility,
    answered: visibility.data !== undefined && (checkAll || changes.data !== undefined),
    behind: changes.data === null ? candidates[0].tableVersion : undefined,
    museums: candidates.filter((museum) =>
      unlisted && !museum.fromJournal ? !unlisted.has(museum.id) : allowed.has(museum.id),
    ),
  };
}

const sameMuseums = (a: RegionMuseum[], b: RegionMuseum[]) =>
  a.length === b.length && a.every((museum, index) => museum === b[index]);

/** The museums the phone's table lists in the city's region, once the server has said which of them Explore may show. */
export function useCityMuseums(cityId: string | undefined) {
  const [reads, setReads] = useState<{ shown: TableRead; newer?: TableRead }>();
  useEffect(() => {
    if (!cityId) return;
    let current = true;
    const refresh = () => {
      museumsInRegion(cityId).then(
        (museums) => {
          const read = { cityId, museums };
          if (current) {
            setReads((last) => (last?.shown.cityId === cityId ? { shown: last.shown, newer: read } : { shown: read }));
          }
        },
        (cause: unknown) => reportError(cause, "explore.city.museums"),
      );
    };
    refresh();
    // Every read of a changed table asks the server again, so a refresh is read once, after its last page.
    const unsubscribe = onVenueMetadataChange((more) => {
      if (!more) refresh();
    });
    return () => {
      current = false;
      unsubscribe();
    };
  }, [cityId]);
  const own = reads?.shown.cityId === cityId ? reads : undefined;
  const shown = useListedMuseums(own?.shown);
  const newer = useListedMuseums(own?.newer);
  // Until the server has answered for a newer table, the last list stays, with its own answers still live.
  if (own?.newer && newer.answered) setReads({ shown: own.newer });
  const { behind } = shown;
  useEffect(() => {
    // Once for each version, so a refresh that fails waits for the next launch or the next time a region opens.
    if (behind !== undefined) refreshVenueTableInBackground({ behind: true });
  }, [behind]);
  // When the open table becomes too old for one answer, every museum is checked again. The last list stays for that check
  // alone: a museum hidden in the meantime goes with its answer, and a failure or another account ends it. Another city
  // starts from no table, and so from an empty list.
  const owner = useLocalOwner();
  const [kept, setKept] = useState<{ owner: string; museums: RegionMuseum[] }>();
  const { answered, error, museums } = shown;
  const ended = kept?.owner !== owner || !!error;
  if (answered && (ended || !sameMuseums(kept.museums, museums))) setKept({ owner, museums });
  if (!answered && kept && ended) setKept(undefined);
  return kept ? { ...shown, museums: kept.museums } : shown;
}
