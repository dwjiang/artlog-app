import type { ConfirmedFields, LabelFlowDisplay } from "../../convex/lib/validators";

// The page was selected using these four fields. Other edits leave its evidence intact.
const WORK_FIELDS = ["title", "artist", "date", "accession"] as const;

export function matchingWebUrl(
  flow: LabelFlowDisplay | undefined,
  fields: Partial<ConfirmedFields>,
): string | undefined {
  if (!flow?.webUrl) return undefined;
  return WORK_FIELDS.every((name) => flow.fields[name]?.value === fields[name]) ? flow.webUrl : undefined;
}
