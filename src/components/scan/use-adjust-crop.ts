import { useState } from "react";
import { Alert } from "react-native";

/** Swaps a result card for the crop editor, asking first when the card holds details the new crop discards. */
export function useAdjustCrop({ hasEdits, discardEdits }: { hasEdits: boolean; discardEdits: () => void }) {
  const [editingCrop, setEditingCrop] = useState(false);
  const adjustCrop = () => {
    if (!hasEdits) {
      setEditingCrop(true);
      return;
    }
    Alert.alert("Adjust this crop?", "Recognition will run again. Unsaved artwork details will be discarded.", [
      { text: "Keep Editing", style: "cancel" },
      {
        text: "Adjust Crop",
        onPress: () => {
          discardEdits();
          setEditingCrop(true);
        },
      },
    ]);
  };
  return { editingCrop, adjustCrop, cancelCrop: () => setEditingCrop(false) };
}
