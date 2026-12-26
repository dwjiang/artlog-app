import type { FunctionArgs, FunctionReturnType } from "convex/server";

import { convexHttpClient } from "@/lib/convex-http-client";

import { api } from "../../../convex/_generated/api";

export type OwnerWall = FunctionReturnType<typeof api.walls.getMine>;
export type LayoutInput = FunctionArgs<typeof api.walls.setLayout>;
export type RequestContext = { token: string; signal: AbortSignal };

export function createWallTransport() {
  return {
    getMine: ({ token, signal }: RequestContext) => convexHttpClient(token, signal).query(api.walls.getMine, {}),
    setLayout: (args: LayoutInput, { token, signal }: RequestContext) =>
      convexHttpClient(token, signal).mutation(api.walls.setLayout, args, { skipQueue: true }),
  };
}
export type WallTransport = ReturnType<typeof createWallTransport>;
