import { isNetworkError } from "@/lib/network-error";

export const CURSOR_PAGE_SIZE = 10;

export type CursorPage<T> = {
  page: T[];
  cursor: string | null;
  isDone: boolean;
};

// Only a continuous chain of current cursors may contribute visible content.
export function readCursorPages<T, R>(
  cursors: (string | null)[],
  results: (R | Error | undefined)[],
  select: (result: R) => CursorPage<T>,
  identify: (item: T) => string,
) {
  const items = new Map<string, T>();
  let validLength = 1;
  let last: CursorPage<T> | undefined;
  let first: R | undefined;
  let loading = false;
  let error: Error | undefined;
  for (let index = 0; index < cursors.length; index++) {
    if (index && (!last || last.isDone || last.cursor !== cursors[index])) {
      break;
    }
    validLength = index + 1;
    const result = results[index];
    if (result instanceof Error) {
      error = result;
      break;
    }
    if (result === undefined) {
      loading = true;
      break;
    }
    first ??= result;
    last = select(result);
    for (const item of last.page) {
      if (!items.has(identify(item))) items.set(identify(item), item);
    }
  }
  const done = !loading && !error && last?.isDone === true;
  const next = last?.cursor;
  const canLoadMore = !loading && !error && !done && next != null && !cursors.slice(0, validLength).includes(next);
  // A transport failure does not revoke earlier pages; permission and server failures do.
  const hideLoaded = !!error && !isNetworkError(error);
  return {
    items: hideLoaded ? [] : [...items.values()],
    first: hideLoaded ? undefined : first,
    loading,
    error,
    done,
    next,
    canLoadMore,
    validLength,
  };
}

// A skipped pager (no read requested) and a stalled one (the server could not advance its cursor) share every other
// flag, so only `skipped` keeps a skipped pager from offering a retry that has nothing to read.
export type PageStatus = "skipped" | "loading" | "error" | "more" | "stalled" | "done";

export function pageStatus(pages: {
  skipped?: boolean;
  loading: boolean;
  error?: Error;
  done: boolean;
  canLoadMore: boolean;
}): PageStatus {
  if (pages.skipped) return "skipped";
  if (pages.error) return "error";
  if (pages.loading) return "loading";
  if (pages.done) return "done";
  return pages.canLoadMore ? "more" : "stalled";
}
