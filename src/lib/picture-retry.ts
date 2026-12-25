import { addNetworkStateListener } from "expo-network";

import { hasInternetSignal } from "./network-state";

const FIRST_WAIT_MS = 2_000;
const LONGEST_WAIT_MS = 30_000;
// iOS downloads this many pictures at a time, so letting more ask at once would not bring them back sooner.
const NEXT_AFTER_ANSWER = 6;

// Pictures whose connection failed, oldest first. One of them asks again after each wait, and every answer lets the next
// ones ask. So a working connection soon serves all of them, while a dead or flapping one costs few requests however many
// pictures are on screen.
const waiting = new Set<() => void>();
let wait = FIRST_WAIT_MS;
let timer: ReturnType<typeof setTimeout> | undefined;
let justOnline: ReturnType<typeof setTimeout> | undefined;
let network: ReturnType<typeof addNetworkStateListener> | undefined;

function askOne() {
  clearTimeout(timer);
  timer = undefined;
  const [ask] = waiting;
  if (!ask) return;
  waiting.delete(ask);
  wait = Math.min(wait * 1.5, LONGEST_WAIT_MS);
  if (waiting.size > 0) timer = setTimeout(askOne, wait);
  ask();
}

/**
 * Calls `ask` once, when it is this picture's turn or the connection works. Returns how to stop waiting.
 * `again` is for a picture that already asked again in this outage. One that was just lost shortens a long wait.
 */
export function askWhenConnected(ask: () => void, again: boolean): () => void {
  if (!again && wait > FIRST_WAIT_MS) {
    wait = FIRST_WAIT_MS;
    clearTimeout(timer);
    timer = undefined;
  }
  waiting.add(ask);
  timer ??= setTimeout(askOne, wait);
  network ??= addNetworkStateListener((state) => {
    // The phone can report this many times in a row.
    if (!hasInternetSignal(state) || justOnline) return;
    justOnline = setTimeout(() => {
      justOnline = undefined;
    }, FIRST_WAIT_MS);
    wait = FIRST_WAIT_MS;
    askOne();
  });
  return () => {
    waiting.delete(ask);
  };
}

/** A picture that asked again got an answer, so the next ones can ask too. */
export function connectionWorks(): void {
  wait = FIRST_WAIT_MS;
  clearTimeout(timer);
  const asks = [...waiting].slice(0, NEXT_AFTER_ANSWER);
  for (const ask of asks) waiting.delete(ask);
  timer = waiting.size > 0 ? setTimeout(askOne, wait) : undefined;
  for (const ask of asks) ask();
}
