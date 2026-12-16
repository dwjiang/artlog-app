import type { VisitVisibility } from "@/shared/journal/contracts";

const REACH: Record<VisitVisibility, number> = { private: 0, friends: 1, public: 2 };

/** Whether `next` shows a visit to more people than `current` does. */
export function isWiderAudience(next: VisitVisibility, current: VisitVisibility): boolean {
  return REACH[next] > REACH[current];
}
