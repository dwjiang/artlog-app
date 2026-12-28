import * as Sentry from "@sentry/react-native";
import { ConvexError } from "convex/values";

import { isLookAroundStorageError } from "../../modules/look-around/src";
import { appStateLabel } from "./app-state";
import { isTransientError } from "./network-error";
import { lastNetworkSignal } from "./network-state";

export type DiagnosticData = Record<string, string | number | boolean | null | undefined>;
type ReportOptions = {
  level?: "warning" | "error";
  data?: DiagnosticData;
  // Codes that are routine answers to an interactive request but a stuck failure for this caller, such as background
  // sync. "all" also keeps offline and cancelled failures, for a caller where any failure is a bug.
  alwaysReport?: readonly string[] | "all";
};

const expectedCodes = new Set([
  "ERR_REQUEST_CANCELED",
  "ERR_LOCATION_SERVICES_DISABLED",
  // The person turned Live Activities off in Settings.
  "ERR_LIVE_ACTIVITIES_NOT_SUPPORTED",
  "not_found",
  "profile_required",
  "username_taken",
  "conflict",
  "friend_limit",
  "invalid_profile",
  "profile_not_allowed",
  "comment_not_allowed",
  "reflection_not_allowed",
  "invalid_visit",
  "invalid_save",
  "invalid_venue",
  "invalid_relationship",
  "invalid_notification",
  "invalid_report",
  "sign_in_required",
  "already_linked",
  "account_device_limit",
  "sign_in_unavailable",
  "nothing_read",
  "label_flagged",
  "feature_off",
  "rate_limited",
  "network",
  "qr_host_not_allowed",
  "qr_no_artwork",
  "scan_restarted",
  "scan_not_found",
  "spend_cap",
  "venue_opted_out",
  "venue_unavailable",
  "search_superseded",
  "unknown_candidate",
  "page_unavailable",
  "bad_lines",
  "album_full",
  "label_unverified",
  "field_mismatch",
  "invalid_scan",
  "recognition_unavailable",
  "recognition_model_retired",
  "saved_artwork_changed",
]);
// When there's no native code, iOS wording depends on the phone's language. SQLite's wording is stable.
const STORAGE_FULL = /\bis out of space\b|\bNo space left on device\b|\bdatabase or disk is full\b/;
const reported = new WeakSet<object>();
const recent = new Map<string, number>();
const expectedMessages = new Set([
  "Journal owner changed",
  "Crop edit cancelled",
  "Photo upload cancelled",
  "Connect to publish your wall",
  "Wall request cancelled",
  "Wall account changed",
  "Wall account is not ready",
  "A wall update is in progress",
  "Refresh your wall first",
]);

function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return;
  const data = error instanceof ConvexError ? error.data : error;
  if (
    data
    && typeof data === "object"
    && "code" in data
    && typeof data.code === "string"
    && /^[\w/-]{1,80}$/.test(data.code)
  ) {
    return data.code;
  }
}

function message(error: unknown): string {
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error && typeof error.message === "string") {
    return error.message;
  }
  return "Unknown error";
}

function expected(error: unknown, alwaysReport: readonly string[] | "all" = []): boolean {
  if (alwaysReport === "all") return false;
  if (isTransientError(error)) return true;
  const code = errorCode(error);
  if (code && alwaysReport.includes(code)) return false;
  return (
    expectedCodes.has(code ?? "")
    || expectedCodes.has(message(error))
    || (error instanceof Error && error.name === "AbortError")
    || expectedMessages.has(message(error))
    || /^This visit is no longer available\b/.test(message(error))
  );
}

function redact(value: string): string {
  if (value.includes("ArgumentValidationError")) {
    return "Convex argument validation failed";
  }
  return value
    .replaceAll(/data:[^\s]+/gi, "[image data]")
    .replaceAll(/(?:https?|file|ph):\/\/[^\s"'<>]+/gi, "[url]")
    .replaceAll(/\bBearer\s+[^\s,;]+/gi, "Bearer [redacted]")
    .replaceAll(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[token]")
    .replaceAll(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[email]")
    .replaceAll(/\b(token|secret|password|authorization|nonce|assertionBase64)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]")
    .replaceAll(/"(token|secret|password|authorization|nonce|assertionBase64)"\s*:\s*"[^"]*"/gi, '"$1":"[redacted]"')
    .replaceAll(/\bFailed query:[\s\S]*/gi, "Database query failed")
    .replaceAll(/\bparams:[\s\S]*/gi, "params: [redacted]")
    .slice(0, 1_000);
}

// Server data can hold user content; its type or key names still point at the throw site.
function dataShape(data: unknown): string {
  if (data === null || typeof data !== "object") return data === null ? "null" : typeof data;
  if (Array.isArray(data)) return "array";
  return `keys:${Object.keys(data)
    .filter((key) => /^\w{1,40}$/.test(key))
    .sort()
    .join(",")
    .slice(0, 120)}`;
}

function safeData(data: DiagnosticData | undefined): DiagnosticData | undefined {
  if (!data) return;
  return Object.fromEntries(
    Object.entries(data)
      .filter(
        ([key]) =>
          !/token|secret|password|email|photo|image|uri|url|path|note|text|query|latitude|longitude|nonce|assertion|keyId|deviceId|accountId|scope|^lat$|^lng$/i.test(
            key,
          ),
      )
      .map(([key, value]) => [key, typeof value === "string" ? redact(value) : value]),
  );
}

export function addBreadcrumb(operation: string, data?: DiagnosticData): void {
  try {
    Sentry.addBreadcrumb({
      category: "app",
      message: operation,
      level: "info",
      data: safeData(data),
    });
  } catch {
    /* Diagnostics must never prevent a save or its recovery. */
  }
}

export function reportError(error: unknown, operation: string, options: ReportOptions = {}): void {
  try {
    const chain: unknown[] = [error];
    // Wrappers keep user-facing copy; their cause holds the actionable native/server failure.
    while (chain.length < 5) {
      const last = chain.at(-1);
      if (!(last instanceof Error) || !last.cause || chain.includes(last.cause)) {
        break;
      }
      chain.push(last.cause);
    }
    if (chain.some((entry) => expected(entry, options.alwaysReport))) return;
    const objects = chain.filter((entry): entry is object => typeof entry === "object" && entry !== null);
    if (objects.some((entry) => reported.has(entry))) return;
    for (const entry of objects) reported.add(entry);
    const cause = chain.at(-1);
    const code = errorCode(cause) ?? errorCode(error);
    // A full phone fails wherever it writes, naming a different file each time, so those failures share one issue.
    const storageFull = chain.some((entry) => isLookAroundStorageError(entry) || STORAGE_FULL.test(message(entry)));
    const description =
      cause instanceof ConvexError
        ? (code ?? "Convex request failed")
        : cause instanceof SyntaxError
          ? "Invalid data could not be parsed"
          : redact(message(cause));
    const key = `${operation}:${code ?? description.slice(0, 200)}`;
    const now = Date.now();
    const previous = recent.get(key);
    if (previous !== undefined && now - previous < 60_000) return;
    recent.delete(key);
    recent.set(key, now);
    if (recent.size > 100) recent.delete(recent.keys().next().value!);

    // Native and Convex errors can contain request bodies as custom properties.
    const normalized = new Error(description);
    normalized.name = cause instanceof Error ? cause.name : "Error";
    if (cause instanceof Error && cause.stack) {
      normalized.stack = `${normalized.name}: ${description}\n${cause.stack
        .split("\n")
        .filter((line) => /^\s+at\s|^[\w$.]+@/.test(line))
        .join("\n")}`;
    }
    Sentry.captureException(normalized, {
      level: storageFull ? "warning" : (options.level ?? "error"),
      ...(storageFull ? { fingerprint: ["storage-full"] } : {}),
      tags: {
        operation,
        ...(code ? { error_code: code } : {}),
        ...(cause instanceof ConvexError && !code ? { convex_data: dataShape(cause.data) } : {}),
      },
      contexts: { operation: safeData(options.data) ?? {} },
    });
  } catch {
    /* Diagnostics must never replace the original error or interrupt retries. */
  }
}

export function sanitizeBreadcrumb(breadcrumb: Sentry.Breadcrumb): Sentry.Breadcrumb | null {
  if (breadcrumb.category === "app") {
    return { ...breadcrumb, data: safeData(breadcrumb.data) };
  }
  // Console/native UI breadcrumbs can include OCR, private notes, coordinates and route parameters.
  if (
    breadcrumb.category !== "http"
    && breadcrumb.category !== "fetch"
    && breadcrumb.category !== "xhr"
    && breadcrumb.category !== "app.lifecycle"
  ) {
    return null;
  }
  const { method, status_code, state } = breadcrumb.data ?? {};
  return {
    ...breadcrumb,
    message: undefined,
    data: { method, status_code, state },
  };
}

export function sanitizeEvent<T extends Sentry.Event>(event: T): T {
  if (
    event.exception?.values?.some(
      ({ mechanism, value }) =>
        mechanism?.type === "onunhandledrejection"
        && value === "fetch failed: The Internet connection appears to be offline.",
    )
  ) {
    event.contexts = {
      ...event.contexts,
      offline_fetch: {
        app_state: appStateLabel(),
        last_network_signal: lastNetworkSignal(),
      },
    };
  }
  delete event.user;
  delete event.request;
  delete event.extra;
  if (event.message) event.message = redact(event.message);
  if (event.logentry) {
    if (event.logentry.message) {
      event.logentry.message = redact(event.logentry.message);
    }
    delete event.logentry.params;
  }
  for (const exception of event.exception?.values ?? []) {
    if (exception.value) {
      exception.value = exception.type === "SyntaxError" ? "Invalid data could not be parsed" : redact(exception.value);
    }
    for (const frame of exception.stacktrace?.frames ?? []) delete frame.vars;
  }
  event.breadcrumbs = event.breadcrumbs
    ?.map(sanitizeBreadcrumb)
    .filter((entry): entry is Sentry.Breadcrumb => entry !== null);
  return event;
}

const spanUrlAttributes = ["url", "http.url", "http.query", "http.fragment"];

// Request paths and queries hold storage keys and presigned signatures; the host is enough to find slow services.
function sanitizeSpan(span: { description?: string; data?: Record<string, unknown> }): void {
  span.description = span.description
    ?.replaceAll(/\b(https?:\/\/[^/\s?#]+)\S*/gi, "$1")
    .replaceAll(/\b(?:file|ph|data):\S+/gi, "[url]");
  for (const key of spanUrlAttributes) delete span.data?.[key];
}

export function sanitizeTransaction<T extends Sentry.Event>(event: T): T {
  sanitizeEvent(event);
  if (event.contexts?.trace) sanitizeSpan(event.contexts.trace);
  for (const span of event.spans ?? []) sanitizeSpan(span);
  return event;
}
