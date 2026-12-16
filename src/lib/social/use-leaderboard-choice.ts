import { useEffect, useRef, useState } from "react";

import { getSetting, setSetting } from "@/db/repos/settings";
import { reportError } from "@/lib/observability";

export type LeaderboardChoice = {
  audience: "friends" | "global";
  metric: "visits" | "artworks";
};
const DEFAULT_CHOICE: LeaderboardChoice = {
  audience: "friends",
  metric: "visits",
};
const KEY = "leaderboard-choice";

function readChoice(value: string | undefined): LeaderboardChoice {
  if (!value) return DEFAULT_CHOICE;
  try {
    const choice = JSON.parse(value);
    return {
      audience: choice?.audience === "global" ? "global" : "friends",
      metric: choice?.metric === "artworks" ? "artworks" : "visits",
    };
  } catch {
    return DEFAULT_CHOICE;
  }
}

type ChoiceState = { status: "loading" } | { status: "ready"; choice: LeaderboardChoice; error?: string };

export function useLeaderboardChoice() {
  const [state, setState] = useState<ChoiceState>({ status: "loading" });
  // Changes build on the ref so several in one render don't overwrite each other.
  const latest = useRef(state);
  const writes = useRef(Promise.resolve());
  const enter = (next: ChoiceState) => {
    latest.current = next;
    setState(next);
  };
  useEffect(() => {
    let active = true;
    // The person's own change outranks whatever the stored choice turns out to be.
    const loaded = (next: ChoiceState) => {
      if (active && latest.current.status === "loading") enter(next);
    };
    void getSetting(KEY).then(
      (value) => loaded({ status: "ready", choice: readChoice(value) }),
      (cause) => {
        reportError(cause, "leaderboard.filters.load");
        loaded({ status: "ready", choice: DEFAULT_CHOICE, error: "Your saved filters could not load." });
      },
    );
    return () => {
      active = false;
    };
  }, []);
  const changeChoice = (update: Partial<LeaderboardChoice>) => {
    const next = { ...(latest.current.status === "ready" ? latest.current.choice : DEFAULT_CHOICE), ...update };
    enter({ status: "ready", choice: next });
    writes.current = writes.current
      .then(() => setSetting(KEY, JSON.stringify(next)))
      .catch((cause) => {
        reportError(cause, "leaderboard.filters.save");
        if (latest.current.status === "ready") {
          enter({
            ...latest.current,
            error: "These filters could not be remembered. Your current selection still works.",
          });
        }
      });
  };
  return {
    choice: state.status === "ready" ? state.choice : DEFAULT_CHOICE,
    loaded: state.status === "ready",
    changeChoice,
    error: state.status === "ready" ? state.error : undefined,
  };
}
