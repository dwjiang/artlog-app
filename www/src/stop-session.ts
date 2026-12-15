const RETRY_MS = 2000;

/**
 * Asks the server to stop a demo phone, up to `attempts` times while the request fails on the network or the server.
 * A phone whose stop fails keeps running, and counting against the live cap, until its inactivity timeout.
 */
export async function stopSession(apiRoot: string, id: string, attempts: number): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    // keepalive lets the request finish while the tab closes, so the phone stops billing at once.
    const response = await fetch(`${apiRoot}/sessions/${id}/stop`, { method: "POST", keepalive: true }).catch(
      () => undefined,
    );
    // A 4xx means the phone is gone or not a demo phone, which no retry changes.
    if ((response && response.status < 500) || attempt >= attempts) return;
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
  }
}
