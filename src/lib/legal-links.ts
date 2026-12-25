import { openBrowserAsync } from "expo-web-browser";

import { reportError } from "@/lib/observability";
import { showErrorToast } from "@/lib/ui/toast";

// Proxies production's Convex pages (www/vercel.json), so every build shows the published policy.
const LEGAL_SITE = "https://artlog.dwjiang.com";

/** Opens a page in the in-app browser, or offers Retry in a toast; `context` names the failure in Sentry. */
export async function openWebPage(url: string, context: string) {
  try {
    await openBrowserAsync(url);
  } catch (cause) {
    reportError(cause, context, { level: "warning" });
    showErrorToast("Couldn’t open the page.", () => void openWebPage(url, context));
  }
}

export function openLegalPage(page: "privacy" | "terms" | "licenses") {
  return openWebPage(`${LEGAL_SITE}/${page}`, "legal.open");
}
