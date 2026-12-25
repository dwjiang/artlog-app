import { useQueries, type RequestForQueries } from "convex/react";
import { useMemo } from "react";

import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useReportError } from "@/hooks/use-report-error";
import { toConfirmedFields, type LabelFormState } from "@/lib/label/fields";
import { useDeviceReady } from "@/lib/use-device-ready";

import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { ConfirmedFields } from "../../../convex/lib/validators";
import type { ResultCandidate } from "./state";

export const MATCH_DELAY_MS = 400;

export type NamingFields = Pick<ConfirmedFields, "title" | "artist" | "date">;

/**
 * Catalogue works the form names, looked up once typing pauses. `fields` are the details the
 * matches came from, so a pick links exactly what the server checked.
 */
export function useCorpusMatches(scanId: Id<"scans"> | undefined, form: LabelFormState) {
  const typed = toConfirmedFields(form);
  const title = typed?.title;
  const artist = typed?.artist;
  const date = typed?.date;
  const named = useMemo(
    (): NamingFields | undefined => (title ? { title, artist, date } : undefined),
    [title, artist, date],
  );
  const fields = useDebouncedValue(named, MATCH_DELAY_MS, named);
  const ready = useDeviceReady();
  const query = useMemo(
    (): RequestForQueries =>
      ready && scanId && fields ? { matches: { query: api.scans.corpusMatches, args: { scanId, fields } } } : {},
    [ready, scanId, fields],
  );
  const { matches }: { matches?: ResultCandidate[] | Error } = useQueries(query);
  useReportError(matches instanceof Error ? matches : undefined, "result.corpus_matches");
  return { matches: Array.isArray(matches) ? matches : [], fields };
}
