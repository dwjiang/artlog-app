import { useState } from "react";
import { Alert } from "react-native";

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
