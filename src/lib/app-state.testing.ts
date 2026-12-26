import { act } from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";

const listeners = new Set<(state: AppStateStatus) => void>();

/** Collects the app's AppState listeners for `changeAppState`; `jest.restoreAllMocks` undoes it, so call it per test. */
export function mockAppState() {
  listeners.clear();
  jest.spyOn(AppState, "addEventListener").mockImplementation((_event, listener) => {
    listeners.add(listener);
    return { remove: () => listeners.delete(listener) };
  });
}

export const changeAppState = (state: AppStateStatus) => act(() => listeners.forEach((listener) => listener(state)));
