import { useAction, useConvex, type ConvexReactClient } from "convex/react";
import { useEffect, useMemo, type ReactNode } from "react";

import { useLocalOwner } from "@/lib/account/owner-store";

import { api } from "../../../convex/_generated/api";
import { ListeningController } from "./listening-controller";
import { createNarrationPlayer } from "./narration-player";
import { createNarrationRenderer } from "./narration-renderer";
import { configureSpokenAudio } from "./spoken-audio-mode";
import { ListeningContext } from "./use-listening";

// Kept out of the component: inside it, the React Compiler caches the controller without the owner and hands the next
// owner the one just disposed.
function createSession(
  owner: string,
  client: ConvexReactClient,
  generate: Parameters<typeof createNarrationRenderer>[0],
) {
  return {
    owner,
    controller: new ListeningController({
      ...createNarrationRenderer(generate, (artwork) => client.query(api.narration.finished, artwork)),
      create: createNarrationPlayer,
      configure: configureSpokenAudio,
    }),
  };
}

export function ListeningProvider({ children }: { children: ReactNode }) {
  const owner = useLocalOwner();
  const client = useConvex();
  const generate = useAction(api.narration.render);
  const session = useMemo(() => createSession(owner, client, generate), [owner, client, generate]);
  useEffect(() => () => session.controller.dispose(), [session]);
  return <ListeningContext value={session.controller}>{children}</ListeningContext>;
}
