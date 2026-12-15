import { createContext, useContext, useEffect, type Dispatch, type SetStateAction } from "react";

/** Counts the screens hiding the tab bar; it shows only when none are. */
export const TabBarVisibility = createContext<Dispatch<SetStateAction<number>> | undefined>(undefined);

export function useHideTabBar(hidden: boolean) {
  const setHiders = useContext(TabBarVisibility);
  useEffect(() => {
    if (!hidden || !setHiders) return;
    setHiders((count) => count + 1);
    return () => setHiders((count) => count - 1);
  }, [hidden, setHiders]);
}
