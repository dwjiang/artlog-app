import {
  createEnvelope,
  createStackParser,
  createTransport,
  getEnvelopeEndpointWithUrlEncodedAuth,
  makeDsn,
  nodeStackLineParser,
  type Event,
  type Transport,
} from "@sentry/core";
import { ConvexError } from "convex/values";

import type { Id } from "../_generated/dataModel";
import { env } from "../_generated/server";
import { r2Diagnostics } from "./r2Diagnostics";
import { tokenFactoryDiagnostics } from "./tokenFactoryDiagnostics";
import { wikidataDiagnostics } from "./wikidataDiagnostics";

const expectedCodes = new Set([
  "spend_cap",
  "rate_limited",
  "feature_off",
  "venue_opted_out",
  "venue_unavailable",
  "not_found",
  "scan_not_found",
  "artwork_not_found",
  "scan_restarted",
  "search_superseded",
  "nothing_read",
  "qr_host_not_allowed",
  "qr_no_artwork",
  "unknown_candidate",
  "unauthenticated",
  "sign_in_required",
  "device_banned",
  "device_not_registered",
  "device_not_attested",
  "invalid_assertion",
  "invalid_attestation",
  "key_mismatch",
  "challenge_invalid",
  "device_already_attested",
  "key_already_registered",
  "invalid_photo",
  "photo_too_large",
  "invalid_media",
  "invalid_profile_photo",
  "invalid_profile",
  "profile_not_allowed",
  "comment_not_allowed",
  "reflection_not_allowed",
  "invalid_comment",
  "invalid_post",
  "invalid_wall",
  "conflict",
  "profile_required",
  "username_taken",
  "sync_scope_changed",
  "claim_required",
  "invalid_scan",
  "recognition_unavailable",
  "recognition_model_retired",
  "saved_artwork_changed",
  "invalid_venue",
  "invalid_activity",
  "invalid_object",
  "invalid_mention",
  "photo_unavailable",
  "bad_features",
  "bad_vector",
  "bad_lines",
  "bad_crop",
  "bad_orb_file",
  "label_unverified",
  "field_mismatch",
  "contribution_busy",
  "contribution_not_found",
  "contributions_changed",
  "crop_already_shared",
  "duplicate_entry",
  "reviewer_required",
  "proposal_not_found",
  "proposal_already_reviewed",
  "object_not_found",
  "proposal_kind_changed",
  "invalid_proposal_evidence",
  "proposal_not_ready",
  "too_many_current_placements",
  "reference_descriptors_required",
  "batch_too_large",
  "invalid_import_file",
  "unknown_key",
  "thumbnail_rights",
]);
const diagnosticCodes = new Set([
  "model_error",
  "model_unconfigured",
  "research_failed",
  "narration_not_configured",
  "narration_unavailable",
  "narration_busy",
  "narration_provider_failed",
  "search_error",
  "search_unconfigured",
  "wikidata_error",
  "artic_error",
  "page_unavailable",
  "attest_unconfigured",
  "apple_unconfigured",
  "apple_revoke_failed",
  "apple_account_mismatch",
  "google_unconfigured",
  "orb_file_missing",
  "orb_file_invalid",
  "import_upload_mismatch",
  "bad_candidates",
  "push_send_failed",
  "push_invalid_credentials",
  "push_message_too_big",
  "push_rate_exceeded",
  "push_rejected",
  "invalid_apple_identity",
  "invalid_google_identity",
  "vector_archive_missing",
  "vector_archive_invalid",
  "file_missing",
  "photo_file_missing",
  "storage_failed",
  "attest_failed",
  "purge_stalled",
  "object_revert_stalled",
  "image_batch_died",
]);
const errorTypes = new Set([
  "Error",
  "TypeError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "TimeoutError",
  "ConvexError",
]);
const parseStack = createStackParser(nodeStackLineParser());
const TIMEOUT_MS = 1500;
let cached: { dsn: string; transport: Transport } | undefined;
const reported = new WeakSet<object>();

function errorData(error: unknown): { code?: string; reason?: string; schema?: string; diagnostics?: unknown } {
  // Plain errors can carry a code and reason as properties; both still pass the allowlists below.
  const data = error instanceof ConvexError ? error.data : error instanceof Error ? error : undefined;
  if (!data || typeof data !== "object") {
    return {};
  }
  const { code, reason, schema, diagnostics } = data as Record<string, unknown>;
  return {
    code: typeof code === "string" ? code : undefined,
    reason: typeof reason === "string" ? reason : undefined,
    schema: typeof schema === "string" ? schema : undefined,
    diagnostics,
  };
}

function frames(error: unknown) {
  const stack = error instanceof Error ? error.stack : typeof error === "string" ? error : undefined;
  return parseStack(stack ?? "")
    .flatMap((frame) => {
      const path =
        frame.filename?.match(/(?:^|\/)(convex\/[\w./-]+\.[cm]?[jt]s)$/)?.[1]
        ?? frame.filename?.match(/^convex:\/user\/([\w./-]+\.js)$/)?.[1];
      return path
        ? [
            {
              filename: path.startsWith("convex/") ? path : `convex/${path}`,
              lineno: frame.lineno,
              colno: frame.colno,
              in_app: true,
            },
          ]
        : [];
    })
    .slice(-30);
}

function transportFor(dsn: string): Transport | undefined {
  if (cached?.dsn === dsn) return cached.transport;
  const parsed = makeDsn(dsn);
  if (!parsed || parsed.protocol !== "https") return;
  const url = getEnvelopeEndpointWithUrlEncodedAuth(parsed);
  const transport = createTransport({ recordDroppedEvent: () => {}, bufferSize: 10 }, async ({ body }) => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const response = await Promise.race([
        fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/x-sentry-envelope" },
          body: typeof body === "string" ? body : new TextDecoder().decode(body),
          signal: controller.signal,
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error("Sentry timeout"));
          }, TIMEOUT_MS);
        }),
      ]);
      return {
        statusCode: response.status,
        headers: {
          "x-sentry-rate-limits": response.headers.get("x-sentry-rate-limits"),
          "retry-after": response.headers.get("retry-after"),
        },
      };
    } finally {
      clearTimeout(timer);
    }
  });
  cached = { dsn, transport };
  return transport;
}

// Catalog ids name public works, never a person, so they can tie an event to the work it affected.
type ReportContext = {
  artworkId?: Id<"artworks">;
  diagnostics?: Record<string, string | number | boolean | undefined>;
};

// Callers pass step names, providers, statuses and timings. Keys and string values must look like identifiers, so
// free text, URLs and email addresses cannot reach the event even if a caller passes one by mistake.
function safeDiagnostics(values: ReportContext["diagnostics"]): Record<string, string | number | boolean> | undefined {
  if (!values) return;
  const safe = Object.fromEntries(
    Object.entries(values).filter(
      ([key, value]) =>
        /^[a-z][a-zA-Z0-9_]{0,39}$/.test(key)
        && (typeof value === "boolean"
          || (typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 1e9)
          || (typeof value === "string" && /^[A-Za-z0-9_.-]{1,60}$/.test(value))),
    ),
  ) as Record<string, string | number | boolean>;
  return Object.keys(safe).length > 0 ? safe : undefined;
}

// Sentry drops every field whose name contains "token", a context's own name included.
function withoutTokenNames(values: Record<string, string | number>): Record<string, string | number> {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key.replace("Tokens", "Units"), value]));
}

export async function reportBackendError(
  error: unknown,
  operation: string,
  context: ReportContext = {},
): Promise<string | null> {
  try {
    // Only the production deployment sets a DSN, so every other deployment stays silent.
    const dsn = env.SENTRY_DSN;
    if (!dsn) return null;
    const { code, reason, schema, diagnostics } = errorData(error);
    const modelDiagnostics = code === "model_error" ? tokenFactoryDiagnostics(diagnostics) : undefined;
    const operationDiagnostics = safeDiagnostics(context.diagnostics);
    const storageDiagnostics = r2Diagnostics(error);
    if ((code && expectedCodes.has(code)) || (error instanceof Error && error.name === "AbortError")) {
      return null;
    }
    // A rethrown error reaches every enclosing reporter; the innermost operation names it best.
    if (typeof error === "object" && error !== null) {
      if (reported.has(error)) return null;
      reported.add(error);
    }
    const transport = transportFor(dsn);
    if (!transport) return null;
    const eventId = crypto.randomUUID().replaceAll("-", "");
    const safeCode = code && diagnosticCodes.has(code) ? code : undefined;
    const safeReason =
      reason
      && /^(http_[2-5]\d\d|empty_page|redirect_off_host|too_many_redirects|api_error|bad_commons_response|invalid_language|bad_response|bad_json|schema|truncated|timeout|network|fetch_failed|invalid_output|sources_unavailable|no_facts|prose_rejected|catalogue_only|first_segment_timeout|invalid_client|invalid_grant|size|decode|unconfigured)$/.test(
        reason,
      )
        ? reason
        : undefined;
    // Error messages, ConvexError.data, arguments and SDK global scopes can contain user content.
    // Build an allowlisted event instead of serializing the original exception.
    const event: Event = {
      event_id: eventId,
      timestamp: Date.now() / 1000,
      platform: "javascript",
      level: "error",
      environment: "production",
      tags: {
        runtime: "convex",
        operation,
        ...(safeCode ? { error_code: safeCode } : {}),
        ...(safeReason ? { reason: safeReason } : {}),
        // Model schema names are code identifiers, never user content.
        ...(schema && /^[A-Za-z]{1,40}$/.test(schema) ? { model_schema: schema } : {}),
        ...(context.artworkId ? { artwork_id: context.artworkId } : {}),
      },
      ...(modelDiagnostics || operationDiagnostics || storageDiagnostics
        ? {
            contexts: {
              ...(modelDiagnostics ? { model_call: withoutTokenNames(modelDiagnostics) } : {}),
              ...(operationDiagnostics ? { operation: operationDiagnostics } : {}),
              ...(storageDiagnostics ? { storage: storageDiagnostics } : {}),
            },
          }
        : {}),
      exception: {
        values: [
          {
            type: error instanceof Error && errorTypes.has(error.name) ? error.name : "Error",
            value: safeCode ?? "Backend operation failed",
            stacktrace: { frames: frames(error) },
          },
        ],
      },
      fingerprint: ["convex", operation, safeCode ?? "{{ default }}"],
    };
    const upstreamDiagnostics = wikidataDiagnostics(error);
    if (upstreamDiagnostics) event.contexts = { ...event.contexts, upstream: upstreamDiagnostics };
    const result = await transport.send(createEnvelope({ event_id: eventId }, [[{ type: "event" }, event]]));
    return result.statusCode && result.statusCode >= 200 && result.statusCode < 300 ? eventId : null;
  } catch {
    return null;
  }
}

/** A photo row still names a file whose bytes are gone; callers answer not_found either way. */
export async function reportMissingStoredFile(operation: string, kind: string): Promise<void> {
  await reportBackendError(new ConvexError({ code: "photo_file_missing" }), operation, { diagnostics: { kind } });
}

export async function withErrorReporting<T>(operation: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    await reportBackendError(error, operation);
    throw error;
  }
}
