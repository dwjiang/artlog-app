/**
 * Whether writing `fields` would change the stored row. Sync sends rows this phone already has, and writing one again
 * makes every open screen read its whole table again.
 */
export function changesRow<Row extends object>(existing: Row, fields: { [Key in keyof Row]?: unknown }): boolean {
  return Object.entries(fields).some(([key, value]) => existing[key as keyof Row] !== value);
}
