import { useState } from "react";

import { useCollectionData } from "@/lib/collection/use-collection-data";

import { CollectionArtworks } from "./collection-artworks";

export function AllArtworksScreen() {
  const [attempt, setAttempt] = useState(0);
  return <AllArtworks key={attempt} onRetry={() => setAttempt((value) => value + 1)} />;
}

function AllArtworks({ onRetry }: { onRetry: () => void }) {
  const data = useCollectionData();
  return <CollectionArtworks {...data} onRetry={onRetry} />;
}
