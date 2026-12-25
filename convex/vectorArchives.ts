import { v } from "convex/values";

import { internalMutation } from "./functions";
import { expireVectorArchiveIfUnreferenced } from "./lib/vectorStore";

export const discard = internalMutation({
  args: { ids: v.array(v.id("files")) },
  returns: v.null(),
  handler: async (ctx, { ids }) => {
    for (const id of ids) await expireVectorArchiveIfUnreferenced(ctx, id);
    return null;
  },
});
