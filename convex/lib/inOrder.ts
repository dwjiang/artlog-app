// Convex's smallest deployments run 16 queries at once, and reading a stored file takes one.
const AT_ONCE = 8;

/**
 * Works through `items` a few at a time and yields the results in order. A failed item throws when its turn comes, so a
 * caller that stops early never sees a later failure.
 */
export async function* inOrder<T, R>(items: readonly T[], work: (item: T) => Promise<R>): AsyncGenerator<R, void> {
  for (let start = 0; start < items.length; start += AT_ONCE) {
    const results = await Promise.allSettled(items.slice(start, start + AT_ONCE).map((item) => work(item)));
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
      yield result.value;
    }
  }
}
