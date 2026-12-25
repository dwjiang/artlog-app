/**
 * Resolves once the JavaScript thread has finished everything already queued. React Native fires timers from the thread's
 * run loop, which only turns when its task queue is empty, so waiting here lets taps, reads and redraws go first.
 */
export function whenIdle(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}
