import { useQueries, type RequestForQueries } from "convex/react";
import {
  getFunctionName,
  makeFunctionReference,
  type FunctionArgs,
  type FunctionReference,
  type FunctionReturnType,
} from "convex/server";
import { useMemo, useState } from "react";

import { useReportError } from "@/hooks/use-report-error";

import { CURSOR_PAGE_SIZE, readCursorPages, type CursorPage } from "./cursor-pages";
import { useQueryBatchRefresh, useQueryRefresh } from "./use-query-refresh";

type Query = FunctionReference<"query", "public">;

export function useSocialQuery<Q extends Query>(query: Q, args: FunctionArgs<Q> | "skip", scope: string) {
  const result = useBatchedSocialQuery(query, args === "skip" ? [] : [args], scope);
  return { ...result, data: result.data?.[0] };
}

/** Keeps a set of bounded reads subscribed and retries them as one screen's result. */
export function useBatchedSocialQuery<Q extends Query>(query: Q, args: FunctionArgs<Q>[], scope: string) {
  const retry = useQueryBatchRefresh(query, args, scope);
  const name = getFunctionName(query);
  const serialized = JSON.stringify(args);
  const key = `${scope}:${name}:${serialized}`;
  const enabled = args.length > 0 && !retry.refreshing;
  const requests = useMemo(
    () =>
      enabled
        ? Object.fromEntries(
            (JSON.parse(serialized) as FunctionArgs<Q>[]).map((batch, index) => [
              `${key}:${index}`,
              { query: makeFunctionReference<"query">(name), args: batch },
            ]),
          )
        : {},
    [enabled, key, name, serialized],
  );
  const results = useQueries(requests);
  // A delivered live result outranks a stale refresh failure; `null` is a valid result, so `??` cannot decide this.
  const live: (FunctionReturnType<Q> | Error | undefined)[] = args.map((_, index) => results[`${key}:${index}`]);
  const failure = live.find((result): result is Error => result instanceof Error);
  const complete = live.every((result) => result !== undefined);
  const answer = enabled ? (failure ?? (complete ? (live as FunctionReturnType<Q>[]) : undefined)) : undefined;
  // A refresh drops the live subscription, so the last result stays on screen until the new subscription answers,
  // even when the refresh read itself fails.
  const [held, setHeld] = useState<{ key: string; data: FunctionReturnType<Q>[] }>();
  const stale = held !== undefined && (held.key !== key || args.length === 0 || answer !== undefined);
  if (stale) setHeld(undefined);
  const holding = held && !stale ? held : undefined;
  const result = answer ?? (enabled && !holding ? retry.error : undefined);
  useReportError(result instanceof Error ? result : undefined, `social.query.${name}`);
  const data = args.length === 0 ? [] : result instanceof Error ? undefined : result;
  return {
    data: holding ? holding.data : data,
    error: result instanceof Error ? result : undefined,
    loading: args.length > 0 && (retry.refreshing || result === undefined),
    refreshing: retry.refreshing || holding !== undefined,
    refresh: () => {
      if (!retry.refreshing && data !== undefined) setHeld({ key, data });
      retry.refresh();
    },
  };
}

type PageItem<Q extends Query> = FunctionReturnType<Q> extends CursorPage<infer T> ? T : never;

export function useCursorPages<Q extends Query, T = PageItem<Q>>(
  query: Q,
  args: Omit<FunctionArgs<Q>, "cursor" | "limit"> | "skip",
  scope: string,
  identify: (item: NoInfer<T>) => string,
  {
    report = true,
    firstPageSize = CURSOR_PAGE_SIZE,
    select,
  }: {
    /** A read started before the session allows it can fail because it was not allowed; it reports only once allowed. */
    report?: boolean;
    firstPageSize?: number;
    /** Finds the page inside a result that is not one itself. */
    select?: (result: FunctionReturnType<Q>) => CursorPage<T>;
  } = {},
) {
  const name = getFunctionName(query);
  const serialized = JSON.stringify(args);
  const key = `${scope}:${name}:${firstPageSize}:${serialized}`;
  const initial = { key, cursors: [null] as (string | null)[], requestedPages: 1 };
  const [state, setState] = useState(initial);
  const current = state.key === key ? state : initial;
  if (state.key !== key) setState(current);
  const retry = useQueryRefresh(
    query,
    args === "skip" ? "skip" : ({ ...args, cursor: null, limit: firstPageSize } as FunctionArgs<Q>),
    scope,
  );
  const enabled = args !== "skip" && !retry.refreshing;
  const queries = useMemo(() => {
    const requests: RequestForQueries = {};
    if (enabled) {
      // Split the first page so the initial read and its continuation still fetch one page in total.
      const opening = [firstPageSize, CURSOR_PAGE_SIZE - firstPageSize];
      current.cursors.forEach((cursor, index) => {
        const limit = opening[index] > 0 ? opening[index] : CURSOR_PAGE_SIZE;
        requests[`${key}:${index}:${cursor}`] = {
          query: makeFunctionReference<"query">(name),
          args: { ...JSON.parse(serialized), cursor, limit },
        };
      });
    }
    return requests;
  }, [enabled, key, name, serialized, current.cursors, firstPageSize]);
  const results = useQueries(queries);
  const answers = current.cursors.map((cursor, index) => (enabled ? results[`${key}:${index}:${cursor}`] : undefined));
  // A refresh drops the live subscription so it resubscribes fresh; the pages delivered before it stay on screen
  // until the new subscription answers, so a pull-to-refresh never blanks the list, even when its read fails.
  const [held, setHeld] = useState<{ key: string; items: T[]; first?: FunctionReturnType<Q> }>();
  const stale = held !== undefined && (held.key !== key || args === "skip" || answers[0] !== undefined);
  if (stale) setHeld(undefined);
  const holding = held && !stale ? held : undefined;
  const live = readCursorPages(
    current.cursors,
    // The refresh reads only the first page, so its failure stands in for that page alone.
    answers.map((answer, index) => (answer === undefined && index === 0 && enabled && !holding ? retry.error : answer)),
    // With `select ?? …` here the React Compiler would skip this hook.
    (result) => (select ? select(result) : (result as CursorPage<T>)),
    identify,
  );
  if (enabled && live.validLength < current.cursors.length) {
    setState({
      ...current,
      cursors: current.cursors.slice(0, live.validLength),
    });
  }
  const pages = holding ? { ...live, items: holding.items, first: holding.first } : live;
  const refreshing = retry.refreshing || holding !== undefined;
  useReportError(report ? pages.error : undefined, `social.query.${name}`);
  return {
    ...pages,
    requestedPages: current.requestedPages,
    skipped: args === "skip",
    refreshing,
    loading: args !== "skip" && (pages.loading || refreshing),
    refresh: () => {
      if (!refreshing && live.first !== undefined) {
        setHeld({ key, items: live.items, first: live.first });
      }
      setState(initial);
      retry.refresh();
    },
    loadMore: () => {
      if (enabled && pages.canLoadMore) {
        setState((previous) => {
          if (previous.key !== key || previous.cursors.includes(pages.next!)) return previous;
          const cursors = [...previous.cursors, pages.next!];
          return { key, cursors, requestedPages: Math.max(previous.requestedPages, cursors.length) };
        });
      }
    },
  };
}
