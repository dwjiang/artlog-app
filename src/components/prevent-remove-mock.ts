type OnPrevented = (event: { repeat: () => void }) => void;

/** Like Expo Router's removal prevention: a blocked removal goes to the screen's callback, whose `repeat` performs it. */
export const mockGuard: { prevented: boolean; onPrevented?: OnPrevented } = { prevented: false };

export function mockRemove(remove: () => void) {
  if (mockGuard.prevented) mockGuard.onPrevented?.({ repeat: remove });
  else remove();
}

export function usePreventRemove(prevented: boolean, onPrevented: OnPrevented) {
  Object.assign(mockGuard, { prevented, onPrevented });
  return () => {
    mockGuard.prevented = false;
  };
}
