import { useAction, useConvex, type ConvexReactClient } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useMemo, type ReactNode } from "react";

import { useLocalOwner } from "@/lib/account/owner-store";

import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { ListeningController } from "./listening-controller";
import { scriptOpening } from "./narration";
import { createNarrationPlayer } from "./narration-player";
import { createNarrationRenderer } from "./narration-renderer";
import { rememberGuide } from "./remembered-guide";
import { configureSpokenAudio } from "./spoken-audio-mode";
import { ListeningContext } from "./use-listening";

// A guide can reach the phone with its artwork's page closed, from the queue or the player.
function received<Guide extends FunctionReturnType<typeof api.narration.finished>>(
  artworkId: Id<"artworks">,
  guide: Guide,
): Guide {
  if (guide) {
    const { facts, researchUpdatedAt, renderId, sentences } = guide;
    rememberGuide(artworkId, { facts, researchUpdatedAt, opening: scriptOpening(sentences) ?? "", renderId });
  }
  return guide;
}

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
      ...createNarrationRenderer(
        async (artwork) => received(artwork.artworkId, await generate(artwork)),
        async (artwork) => received(artwork.artworkId, await client.query(api.narration.finished, artwork)),
      ),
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
