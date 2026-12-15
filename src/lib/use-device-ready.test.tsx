import { fireEvent, render, screen } from "@testing-library/react-native";
import { Text } from "react-native";

import { useDeviceReady, useDeviceStatus } from "./use-device-ready";

const mockReportError = jest.fn();
const mockDevice = { deviceId: "device-a", attested: true, trustWeight: 1 };
// Like the Convex client: one result per query while anyone subscribes, asked for again only once everyone has left.
const mockClient = {
  authenticated: true,
  answer: (): unknown => mockDevice,
  asked: 0,
  subscribers: 0,
  result: undefined as unknown,
  listeners: new Set<() => void>(),
};
jest.mock("@/lib/observability", () => ({ reportError: (...args: unknown[]) => mockReportError(...args) }));
jest.mock("convex/react", () => {
  const { useEffect, useReducer } = jest.requireActual<typeof import("react")>("react");
  return {
    useConvexAuth: () => ({ isAuthenticated: mockClient.authenticated }),
    useQueries: (requests: Record<string, unknown>) => {
      const subscribed = Object.keys(requests).length > 0;
      const [, update] = useReducer((count: number) => count + 1, 0);
      useEffect(() => {
        if (!subscribed) return;
        mockClient.listeners.add(update);
        if (mockClient.subscribers++ === 0) {
          mockClient.asked++;
          void Promise.resolve().then(() => {
            if (mockClient.subscribers === 0) return;
            mockClient.result = mockClient.answer();
            for (const listener of mockClient.listeners) listener();
          });
        }
        return () => {
          mockClient.listeners.delete(update);
          if (--mockClient.subscribers === 0) mockClient.result = undefined;
        };
      }, [subscribed]);
      return subscribed ? { device: mockClient.result } : {};
    },
  };
});

function Screen({ name }: { name: string }) {
  const device = useDeviceStatus();
  const ready = useDeviceReady();
  return (
    <Text accessibilityRole="button" onPress={device.retry}>
      {`${name}: ${device.status}${ready ? ", ready" : ""}`}
    </Text>
  );
}

beforeEach(() => {
  mockReportError.mockClear();
  mockClient.authenticated = true;
  mockClient.answer = () => mockDevice;
  mockClient.asked = 0;
});

it("is pending until the session is signed in, then ready once the device row exists", async () => {
  mockClient.authenticated = false;
  const view = await render(<Screen name="Search" />);
  expect(screen.getByText("Search: pending")).toBeOnTheScreen();
  expect(mockClient.asked).toBe(0);
  mockClient.authenticated = true;
  mockClient.answer = () => null;
  await view.rerender(<Screen name="Search" />);
  expect(screen.getByText("Search: pending")).toBeOnTheScreen();
  await view.unmount();
  mockClient.answer = () => mockDevice;
  await render(<Screen name="Search" />);
  expect(screen.getByText("Search: ready, ready")).toBeOnTheScreen();
});

it("reports a failed device check and asks the server again on retry, even while other screens hold it", async () => {
  mockClient.answer = () => new Error("device_banned");
  await render(
    <>
      <Screen name="Artwork" />
      <Screen name="Search" />
    </>,
  );
  expect(screen.getByText("Artwork: failed")).toBeOnTheScreen();
  expect(screen.getByText("Search: failed")).toBeOnTheScreen();
  expect(mockReportError).toHaveBeenCalledWith(expect.any(Error), "auth.device_status");
  expect(mockClient.asked).toBe(1);

  mockClient.answer = () => mockDevice;
  await fireEvent.press(screen.getByText("Artwork: failed"));
  expect(mockClient.asked).toBe(2);
  expect(screen.getByText("Artwork: ready, ready")).toBeOnTheScreen();
  expect(screen.getByText("Search: ready, ready")).toBeOnTheScreen();

  // A ready device has nothing to retry.
  await fireEvent.press(screen.getByText("Artwork: ready, ready"));
  expect(mockClient.asked).toBe(2);
});
