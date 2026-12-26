import { useEffect, useEffectEvent } from "react";

import { reportError } from "@/lib/observability";

/** Reports a query's `error` when it appears or changes. */
export function useReportError(
  error: Error | null | undefined,
  ...context: [operation: string, options?: Parameters<typeof reportError>[2]]
) {
  const report = useEffectEvent((cause: Error) => reportError(cause, ...context));
  useEffect(() => {
    if (error) report(error);
  }, [error]);
}
