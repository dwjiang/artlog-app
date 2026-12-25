import { compareText } from "../compare-text";

export function stableStringify(payload: object): string {
  const json = JSON.stringify(payload, (_key, value: unknown) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return value;
    }
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => compareText(a, b)));
  });
  if (json === undefined) {
    throw new TypeError("Payload must be JSON serializable");
  }
  return json;
}
