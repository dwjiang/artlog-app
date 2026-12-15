import { useState } from "react";

type CameraSession = { status: "starting" } | { status: "ready" } | { status: "failed"; message: string };

/** The preview session a capture screen gates its shutter on. A failure stays until the session starts again. */
export function useCameraSession() {
  const [session, setSession] = useState<CameraSession>({ status: "starting" });
  return {
    ready: session.status === "ready",
    error: session.status === "failed" ? session.message : undefined,
    started: () => setSession({ status: "ready" }),
    stopped: () => setSession((current) => (current.status === "failed" ? current : { status: "starting" })),
    failed: (message: string) => setSession({ status: "failed", message }),
  };
}
