import { addNetworkStateListener } from "expo-network";

import { hasInternetSignal } from "./network-state";

const FIRST_WAIT_MS = 2_000;
const LONGEST_WAIT_MS = 30_000;

// Pictures whose connection failed, oldest first. One of them asks again after each wait and the rest follow once it gets
// an answer, so an outage costs a few requests however many pictures are on screen.
const waiting = new Set<() => void>();
let wait = FIRST_WAIT_MS;
let askedAt = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let network: ReturnType<typeof addNetworkStateListener> | undefined;

function askOne() {
  clearTimeout(timer);
  timer = undefined;
  const [ask] = waiting;
  if (!ask) return;
  waiting.delete(ask);
  askedAt = Date.now();
  wait = Math.min(wait * 1.5, LONGEST_WAIT_MS);
  if (waiting.size > 0) timer = setTimeout(askOne, wait);
  ask();
}

/** Calls `ask` once, when it is this picture's turn or as soon as the connection works. Returns how to stop waiting. */
export function askWhenConnected(ask: () => void): () => void {
  if (waiting.size === 0 && Date.now() - askedAt > LONGEST_WAIT_MS) wait = FIRST_WAIT_MS;
  waiting.add(ask);
  timer ??= setTimeout(askOne, wait);
  network ??= addNetworkStateListener((state) => {
    if (hasInternetSignal(state)) askOne();
  });
  return () => {
    waiting.delete(ask);
  };
}

/** A picture that asked again got an answer, so the others can ask too. */
export function connectionWorks(): void {
  clearTimeout(timer);
  timer = undefined;
  wait = FIRST_WAIT_MS;
  const asks = [...waiting];
  waiting.clear();
  for (const ask of asks) ask();
}
