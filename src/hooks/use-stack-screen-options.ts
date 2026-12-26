import { NavigationTheme } from "@/constants/theme";

import { useReducedMotion } from "./use-reduced-motion";

/** The look every stack shares, with a cross-fade while Reduce Motion is on. */
export function useStackScreenOptions() {
  const animation = useReducedMotion() ? "fade" : "default";
  return { ...NavigationTheme, animation, animationMatchesGesture: true } as const;
}
