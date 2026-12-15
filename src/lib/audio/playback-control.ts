import type { ListeningState } from "./listening-controller";
import { preparationLabel } from "./narration-preparation";

export function playbackControl({
  phase,
  preparationStage,
  playing,
}: Pick<ListeningState, "phase" | "preparationStage" | "playing">) {
  if (phase === "loading") return { kind: "preparing", label: preparationLabel(preparationStage) } as const;
  if (phase === "error") return { kind: "retry", icon: "arrow.clockwise", label: "Retry narration" } as const;
  return playing
    ? ({ kind: "pause", icon: "pause.fill", label: "Pause narration" } as const)
    : ({ kind: "play", icon: "play.fill", label: "Play narration" } as const);
}
