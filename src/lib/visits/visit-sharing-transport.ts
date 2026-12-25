import type { FunctionArgs, FunctionReturnType } from "convex/server";

import { convexHttpClient } from "@/lib/convex-http-client";
import type { RequestContext } from "@/lib/wall/wall-transport";

import { api } from "../../../convex/_generated/api";

export type ShareSelection = FunctionArgs<typeof api.sharedVisits.publish>;
export type ShareState = FunctionReturnType<typeof api.sharedVisits.getState>;
export function createVisitSharingTransport() {
  return {
    getState: (args: FunctionArgs<typeof api.sharedVisits.getState>, { token, signal }: RequestContext) =>
      convexHttpClient(token, signal).query(api.sharedVisits.getState, args),
    publish: (args: ShareSelection, { token, signal }: RequestContext) =>
      convexHttpClient(token, signal).action(api.sharedVisits.publish, args),
  };
}
export type VisitSharingTransport = ReturnType<typeof createVisitSharingTransport>;
