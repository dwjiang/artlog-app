type Diagnostics = {
  provider: "wikidata" | "wikipedia" | "commons";
  stage: "entities" | "search" | "extracts" | "pageimages" | "imageinfo" | "parse" | "query";
};
const diagnostics = new WeakMap<object, Diagnostics>();

// Kept off ConvexError.data, which is serialized to callers.
export function rememberWikidataFailure(error: object, api: string, params: Record<string, string>): void {
  const provider =
    api === "https://www.wikidata.org/w/api.php"
      ? "wikidata"
      : api === "https://commons.wikimedia.org/w/api.php"
        ? "commons"
        : /^https:\/\/[a-z]{2,3}(?:-[a-z0-9]+)*\.wikipedia\.org\/w\/api\.php$/.test(api)
          ? "wikipedia"
          : undefined;
  const stage =
    params.action === "wbgetentities"
      ? "entities"
      : params.action === "wbsearchentities"
        ? "search"
        : params.action === "parse"
          ? "parse"
          : params.action === "query"
            ? params.prop === "extracts" || params.prop === "pageimages" || params.prop === "imageinfo"
              ? params.prop
              : "query"
            : undefined;
  if (provider && stage) diagnostics.set(error, { provider, stage });
}

export function wikidataDiagnostics(error: unknown): Diagnostics | undefined {
  return typeof error === "object" && error !== null ? diagnostics.get(error) : undefined;
}
