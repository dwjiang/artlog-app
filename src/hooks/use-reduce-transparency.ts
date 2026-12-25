import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

// iOS answers only asynchronously, so a surface mounted later starts from the last answer instead of as glass.
let lastKnown = false;

/** Whether Reduce Transparency is on, following changes while mounted. */
export function useReduceTransparency(): boolean {
  const [reduceTransparency, setReduceTransparency] = useState(lastKnown);
  useEffect(() => {
    const update = (enabled: boolean) => {
      lastKnown = enabled;
      setReduceTransparency(enabled);
    };
    let active = true;
    let receivedChange = false;
    void (async () => {
      const enabled = await AccessibilityInfo.isReduceTransparencyEnabled();
      if (active && !receivedChange) update(enabled);
    })();
    const subscription = AccessibilityInfo.addEventListener("reduceTransparencyChanged", (enabled) => {
      receivedChange = true;
      update(enabled);
    });
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);
  return reduceTransparency;
}
