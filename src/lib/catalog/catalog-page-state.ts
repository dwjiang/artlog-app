export type CatalogPageState = "offline" | "error" | "loading" | "unavailable" | "loaded";

/**
 * What a catalog page shows. An answer already on screen outlasts a dropped connection; with nothing loaded, being
 * offline explains the page before a failed read or device check does.
 */
export function catalogPageState(
  page: { data: unknown; error?: Error },
  catalog: { offline: boolean; error?: Error },
): CatalogPageState {
  if (page.data === null) return "unavailable";
  if (page.data !== undefined) return "loaded";
  if (catalog.offline) return "offline";
  if (page.error || catalog.error) return "error";
  return "loading";
}
