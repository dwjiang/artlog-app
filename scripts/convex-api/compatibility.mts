// Shapes follow `npx convex function-spec` output.
export type Validator =
  | { type: "any" | "string" | "number" | "bigint" | "boolean" | "null" | "bytes" }
  | { type: "literal"; value: unknown }
  | { type: "id"; tableName: string }
  | { type: "array"; value: Validator }
  | { type: "object"; value: Record<string, Field> }
  | { type: "record"; keys: Validator; values: Field }
  | { type: "union"; value: Validator[] };

type Field = { fieldType: Validator; optional: boolean };

export type FunctionSpec =
  | {
      identifier: string;
      functionType: "Query" | "Mutation" | "Action";
      visibility: { kind: "public" | "internal" };
      args: Validator | null;
      // Null when the function declares no validator.
      returns: Validator | null;
    }
  | { functionType: "HttpAction"; method: string; path: string };

type Direction = "args" | "returns";

/** Lists changes that would break a client built against `before`; `removable` functions may go but not change. */
export function breakingChanges(
  before: FunctionSpec[],
  after: FunctionSpec[],
  removable: ReadonlySet<string> = new Set(),
): string[] {
  const functions = new Map(after.flatMap((spec) => ("identifier" in spec ? [[spec.identifier, spec]] : [])));
  const routes = new Set(after.flatMap((spec) => ("identifier" in spec ? [] : [routeName(spec)])));
  const problems: string[] = [];
  for (const old of before) {
    if (!("identifier" in old)) {
      if (!routes.has(routeName(old))) problems.push(`${routeName(old)}: route removed`);
      continue;
    }
    if (old.visibility.kind !== "public") continue;
    const name = old.identifier.replace(/\.js:/, ":");
    const current = functions.get(old.identifier);
    if (!current || current.visibility.kind !== "public") {
      if (!removable.has(old.identifier)) problems.push(`${name}: removed or made internal`);
      continue;
    }
    if (current.functionType !== old.functionType) {
      problems.push(`${name}: changed from ${old.functionType} to ${current.functionType}`);
    }
    if (!accepts(current.args, old.args, "args")) {
      problems.push(`${name}: rejects arguments the previous version accepted`);
    }
    if (!accepts(old.returns, current.returns, "returns")) {
      problems.push(`${name}: can return values the previous version never returned`);
    }
  }
  return problems;
}

function routeName(route: { method: string; path: string }) {
  return `${route.method} ${route.path}`;
}

// Whether every value `source` allows is also allowed where `target` is expected.
function accepts(target: Validator | null, source: Validator | null, direction: Direction): boolean {
  if (!target || target.type === "any") return true;
  if (!source) return false;
  if (source.type === "union") return source.value.every((member) => accepts(target, member, direction));
  if (target.type === "union") return target.value.some((member) => accepts(member, source, direction));
  switch (source.type) {
    case "any":
      return false;
    case "literal":
      return target.type === "literal"
        ? JSON.stringify(target.value) === JSON.stringify(source.value)
        : target.type === typeof source.value;
    case "id":
      return target.type === "string" || (target.type === "id" && target.tableName === source.tableName);
    case "array":
      return target.type === "array" && accepts(target.value, source.value, direction);
    case "record":
      return (
        target.type === "record"
        && accepts(target.keys, source.keys, direction)
        && accepts(target.values.fieldType, source.values.fieldType, direction)
      );
    case "object":
      return target.type === "object" && objectAccepts(target.value, source.value, direction);
    default:
      return target.type === source.type;
  }
}

function objectAccepts(target: Record<string, Field>, source: Record<string, Field>, direction: Direction) {
  for (const [name, field] of Object.entries(target)) {
    const provided = Object.hasOwn(source, name) ? source[name] : undefined;
    if (!provided) {
      if (!field.optional) return false;
      continue;
    }
    if (provided.optional && !field.optional) return false;
    if (!accepts(field.fieldType, provided.fieldType, direction)) return false;
  }
  // Argument validation rejects unknown fields; app code ignores extra returned fields.
  return direction === "returns" || Object.keys(source).every((name) => Object.hasOwn(target, name));
}
