import { useState } from "react";

/**
 * Whether the edit form shown under `cardKey` (`undefined` while none is shown) holds unsaved edits. A form that is
 * replaced or hidden loses its draft, so its edits are forgotten even if it comes back under the same key.
 */
export function useCardEdits(cardKey: string | undefined) {
  const [editedCard, setEditedCard] = useState<string>();
  if (editedCard !== undefined && editedCard !== cardKey) setEditedCard(undefined);
  return {
    hasEdits: editedCard !== undefined && editedCard === cardKey,
    onDraftChange: (changed: boolean) => setEditedCard(changed ? cardKey : undefined),
    discardEdits: () => setEditedCard(undefined),
  };
}
