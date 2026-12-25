import { useState, type ReactNode } from "react";

import { listSavedWorks } from "@/db/repos/saved-works";
import type { SavedWork } from "@/db/schema";
import { useLiveQuery } from "@/db/use-live-query";
import { useReportError } from "@/hooks/use-report-error";
import { useLocalOwner } from "@/lib/account/owner-store";

import { ArtworkQueryState } from "./artwork-query-state";

type Props = {
  savedId: string;
  /** Shown beside the loading, missing and failed states. */
  toolbar?: ReactNode;
  children: (work: SavedWork, works: readonly SavedWork[]) => ReactNode;
};

/** Finds one of your saved artworks, with your whole collection, for the page that shows it. */
export function SavedWorkQuery(props: Props) {
  const owner = useLocalOwner();
  const [attempt, setAttempt] = useState(0);
  return (
    <OwnedWorkQuery
      key={`${owner}:${props.savedId}:${attempt}`}
      {...props}
      owner={owner}
      onRetry={() => setAttempt((value) => value + 1)}
    />
  );
}

function OwnedWorkQuery({
  owner,
  savedId,
  toolbar,
  children,
  onRetry,
}: Props & { owner: string; onRetry: () => void }) {
  const { data, error, updatedAt } = useLiveQuery(listSavedWorks(owner), [owner]);
  useReportError(error, "collection.artwork.load");
  const work = data.find((row) => row.owner === owner && row.localId === savedId);
  if (work) return children(work, data);
  return (
    <>
      <ArtworkQueryState item="Artwork" loading={!updatedAt} error={error} onRetry={onRetry} />
      {toolbar}
    </>
  );
}
