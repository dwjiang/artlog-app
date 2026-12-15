import { getSetting, removeSetting, setSetting } from "@/db/repos/settings";
import { getLocalOwner } from "@/lib/account/owner-store";
import { reportError } from "@/lib/observability";

import type { Id } from "../../../convex/_generated/dataModel";
import { labelEvidence, type LabelEvidence } from "../../../convex/lib/validators";
import { LABEL_FIELD_NAMES, type FieldState, type LabelFormState } from "./fields";

const key = (scanId: Id<"scans">, owner: string) => `labelDraft:${owner}:${scanId}`;

type LabelDraft = { state: LabelFormState };

const EVIDENCE = new Set<unknown>(labelEvidence.members.map((member) => member.value));

const parseField = (stored: unknown): FieldState | undefined => {
  if (typeof stored !== "object" || stored === null) return;
  const { value, original, evidence } = stored as Record<string, unknown>;
  if (typeof value !== "string" || typeof original !== "string") return;
  return EVIDENCE.has(evidence) ? { value, original, evidence: evidence as LabelEvidence } : { value, original };
};

// Rebuilt field by field, so keys written by other builds (such as lock flags) never reach the form.
const parseDraft = (stored: string): LabelFormState | undefined => {
  let draft: unknown;
  try {
    draft = JSON.parse(stored);
  } catch {
    return;
  }
  const fields = (draft as { state?: unknown } | null)?.state;
  if (typeof fields !== "object" || fields === null) return;
  const state = {} as LabelFormState;
  for (const name of LABEL_FIELD_NAMES) {
    const field = parseField((fields as Record<string, unknown>)[name]);
    if (!field) return;
    state[name] = field;
  }
  return state;
};

/** The saved draft's form; an unreadable draft counts as none, so the form falls back to the reading. */
export async function loadLabelDraft(
  scanId: Id<"scans">,
  owner = getLocalOwner(),
): Promise<LabelFormState | undefined> {
  const stored = await getSetting(key(scanId, owner));
  if (stored === undefined) return;
  const state = parseDraft(stored);
  if (!state) reportError(new Error("Unreadable label draft"), "label.restore_draft", { level: "warning" });
  return state;
}

// Keep the original values before verification can replace the server's fields.
export function saveLabelDraft(scanId: Id<"scans">, state: LabelFormState, owner = getLocalOwner()): Promise<void> {
  return setSetting(key(scanId, owner), JSON.stringify({ state } satisfies LabelDraft));
}

export function clearLabelDraft(scanId: Id<"scans">, owner = getLocalOwner()): Promise<void> {
  return removeSetting(key(scanId, owner));
}
