import { act, renderHook } from "@testing-library/react-native";

import { useCameraSession } from "./use-camera-session";

it("is ready only between a start and the next stop", async () => {
  const { result } = await renderHook(useCameraSession);
  expect(result.current.ready).toBe(false);
  await act(() => result.current.started());
  expect(result.current.ready).toBe(true);
  await act(() => result.current.stopped());
  expect(result.current.ready).toBe(false);
  expect(result.current.error).toBeUndefined();
});

it("is never ready while it reports a failure, which lasts until the session starts again", async () => {
  const { result } = await renderHook(useCameraSession);
  await act(() => result.current.started());
  await act(() => result.current.failed("Could not start the camera."));
  expect(result.current).toMatchObject({ ready: false, error: "Could not start the camera." });
  await act(() => result.current.stopped());
  expect(result.current).toMatchObject({ ready: false, error: "Could not start the camera." });
  await act(() => result.current.started());
  expect(result.current).toMatchObject({ ready: true, error: undefined });
});
