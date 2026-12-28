import { ConvexError } from "convex/values";

import { internal } from "../_generated/api";
import { type ActionCtx, env } from "../_generated/server";
import { fetchText, userAgent } from "./politeFetch";
import { reserveSpend } from "./spend";
import { tokenFactoryDiagnostics } from "./tokenFactoryDiagnostics";

const DEFAULT_TIMEOUT_MS = 8000;
const MAX_RETRY_DELAY_MS = 5000;
const MAX_RESPONSE_BYTES = 1024 * 1024;

export type ChatJsonRequest<T> = {
  model: string;
  system: string;
  /** Finished exchanges shown as earlier turns, for work the model learns better from than from rules. */
  examples?: readonly { user: string; assistant: string }[];
  user: string;
  schemaName: string;
  schema: Record<string, unknown>;
  maxTokens: number;
  parse: (value: unknown) => T | null;
  timeoutMs?: number;
  /** Also retry transport failures, sharing the HTTP retry. Any retry must finish by this Unix time in ms. */
  retryFetchUntil?: number;
  signal?: AbortSignal;
  /** Zero unless the caller wants drafts that differ from one another. */
  temperature?: number;
};

type TokenUsage = { promptTokens: number; completionTokens: number };

// `calls` counts every request sent, including the retry.
export type ChatJsonResponse<T> = { value: T; calls: number };

// Each request may retry once. Count on dispatch so a cancelled round still pays for in-flight work.
export async function reserveChat(ctx: ActionCtx, requests: number) {
  const reserved = 2 * requests;
  const day = await reserveSpend(ctx, "tokenFactory", reserved);
  let actual = 0;
  return {
    ask: async <T>(request: ChatJsonRequest<T>): Promise<T> => (await chatJson(request, () => actual++)).value,
    reconcile: () => ctx.runMutation(internal.spend.reconcile, { kind: "tokenFactory", day, reserved, actual }),
  };
}

export function retryDelayMs(retryAfter: string | null, now = Date.now()): number {
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) {
      return Math.min(MAX_RETRY_DELAY_MS, Math.max(0, seconds * 1000));
    }
    const at = Date.parse(retryAfter);
    if (Number.isFinite(at)) {
      return Math.min(MAX_RETRY_DELAY_MS, Math.max(0, at - now));
    }
  }
  return 1000;
}

async function waitForRetry(delay: number, deadline: number, signal?: AbortSignal) {
  if (signal?.aborted || Date.now() + delay >= deadline) return 0;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(finish, delay);
    function finish() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    }
    signal?.addEventListener("abort", finish);
  });
  return deadline - Date.now();
}

// `schema` names the call that failed, so a report tells a fact sheet from a review or a guide.
function modelError(reason: string, calls: number, schema: string, diagnostics: Record<string, unknown>) {
  return new ConvexError({
    code: "model_error",
    reason,
    calls,
    schema,
    diagnostics: tokenFactoryDiagnostics({ ...diagnostics, calls })!,
  });
}

function tokenUsage(json: unknown): TokenUsage | undefined {
  const { usage } = json as { usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } };
  return typeof usage?.prompt_tokens === "number" && typeof usage.completion_tokens === "number"
    ? { promptTokens: usage.prompt_tokens, completionTokens: usage.completion_tokens }
    : undefined;
}

type Choice = { message?: { content?: unknown }; finish_reason?: unknown };

function parseCompletion<T>(
  choice: Choice | undefined,
  parse: (value: unknown) => T | null,
  calls: number,
  schema: string,
  diagnostics: Record<string, unknown>,
): T {
  const content = choice?.message?.content;
  if (choice?.finish_reason === "length") {
    throw modelError("truncated", calls, schema, {
      ...diagnostics,
      stage: "completion",
      trailingWhitespaceChars: typeof content === "string" ? content.length - content.trimEnd().length : undefined,
    });
  }
  if (typeof content !== "string") {
    throw modelError("bad_response", calls, schema, { ...diagnostics, stage: "completion" });
  }
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    throw modelError("bad_json", calls, schema, { ...diagnostics, stage: "json" });
  }
  const parsed = parse(value);
  if (parsed === null) throw modelError("schema", calls, schema, { ...diagnostics, stage: "schema" });
  return parsed;
}

// Every task runs without reasoning; with a strict schema it is faster and no less grounded. Each provider has its
// own switch for it.
function providerFor(model: string) {
  if (model.startsWith("deepseek/")) {
    return {
      url: "https://ai-gateway.vercel.sh/v1/chat/completions",
      apiKey: env.AI_GATEWAY_API_KEY,
      // Never add `order` or `only`: naming providers skips the team's Token Pass and bills credits instead.
      options: { reasoning_effort: "none", providerOptions: { gateway: { zeroDataRetention: true } } },
    };
  }
  return {
    url: "https://api.tokenfactory.nebius.com/v1/chat/completions",
    apiKey: env.NEBIUS_API_KEY,
    options: { chat_template_kwargs: { enable_thinking: false } },
  };
}

export function isModelConfigured(model: string): boolean {
  return !!providerFor(model).apiKey;
}

export async function chatJson<T>(request: ChatJsonRequest<T>, onAttempt?: () => void): Promise<ChatJsonResponse<T>> {
  const { url, apiKey, options } = providerFor(request.model);
  if (!apiKey) throw new ConvexError({ code: "model_unconfigured", calls: 0 });
  const messages = [
    { role: "system", content: request.system },
    ...(request.examples ?? []).flatMap(({ user, assistant }) => [
      { role: "user", content: user },
      { role: "assistant", content: assistant },
    ]),
    { role: "user", content: request.user },
  ];
  const init: RequestInit = {
    method: "POST",
    signal: request.signal,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": userAgent(),
    },
    body: JSON.stringify({
      model: request.model,
      messages,
      response_format: {
        type: "json_schema",
        json_schema: {
          name: request.schemaName,
          strict: true,
          schema: request.schema,
        },
      },
      temperature: request.temperature ?? 0,
      max_tokens: request.maxTokens,
      ...options,
    }),
  };
  let calls = 0;
  let previousHttpStatus: number | undefined;
  let timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const retryUntil = request.retryFetchUntil ?? Infinity;
  for (;;) {
    if (request.signal?.aborted) throw new Error("Model request cancelled");
    onAttempt?.();
    calls++;
    const started = Date.now();
    const diagnostics = (stage: string) => ({
      model: request.model,
      maxTokens: request.maxTokens,
      inputChars: messages.reduce((total, { content }) => total + content.length, 0),
      timeoutMs,
      elapsedMs: Date.now() - started,
      stage,
      previousHttpStatus,
    });
    let page;
    try {
      page = await fetchText(url, init, { timeoutMs, maxBytes: MAX_RESPONSE_BYTES });
    } catch (error) {
      const remaining = retryUntil - Date.now();
      if (calls < 2 && request.retryFetchUntil !== undefined && remaining > 0 && !request.signal?.aborted) {
        timeoutMs = Math.min(timeoutMs, remaining);
        continue;
      }
      throw modelError("fetch_failed", calls, request.schemaName, {
        ...diagnostics("fetch"),
        fetchErrorName: error instanceof Error ? error.name : "other",
      });
    }
    if (calls < 2 && (page.status === 429 || page.status >= 500)) {
      const delay = retryDelayMs(page.headers.get("retry-after"));
      const remaining = await waitForRetry(delay, retryUntil, request.signal);
      if (remaining > 0) {
        previousHttpStatus = page.status;
        timeoutMs = Math.min(timeoutMs, remaining);
        continue;
      }
    }
    if (page.status !== 200) throw modelError(`http_${page.status}`, calls, request.schemaName, diagnostics("http"));
    let json: unknown;
    try {
      json = JSON.parse(page.body);
    } catch {
      throw modelError("bad_response", calls, request.schemaName, diagnostics("response"));
    }
    if (!json || typeof json !== "object" || Array.isArray(json)) {
      throw modelError("bad_response", calls, request.schemaName, diagnostics("response"));
    }
    const usage = tokenUsage(json);
    const choice = (json as { choices?: Choice[] }).choices?.[0];
    const completionDiagnostics = {
      ...diagnostics("completion"),
      ...usage,
      finishReason: choice?.finish_reason,
      outputChars: typeof choice?.message?.content === "string" ? choice.message.content.length : undefined,
    };
    // Tokens are what the bill counts and the spend table only counts calls; one line per answer,
    // before the content is checked, keeps every model's cost measurable from the logs.
    console.log(
      "tokenFactory usage",
      JSON.stringify({ model: request.model, schema: request.schemaName, ...usage, ms: Date.now() - started, calls }),
    );
    return { value: parseCompletion(choice, request.parse, calls, request.schemaName, completionDiagnostics), calls };
  }
}
