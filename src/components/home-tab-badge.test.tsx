import { act, render, screen, within } from "@testing-library/react-native";
import type { ReactNode } from "react";

import TabsLayout from "@/app/(tabs)/_layout";
import { useHideTabBar } from "@/components/tab-bar-visibility";
import { addBreadcrumb } from "@/lib/observability";

let mockUnseen = 0;
let mockListening = false;
let mockHidden = false;
let mockTab = "(home)";
const mockTransitionEnd = new Set<(event: { data: { closing: boolean } }) => void>();
const mockNavigation = {
  addListener: (_event: "transitionEnd", listener: (event: { data: { closing: boolean } }) => void) => {
    mockTransitionEnd.add(listener);
    return () => mockTransitionEnd.delete(listener);
  },
};

function MockTabScreen() {
  useHideTabBar(mockHidden);
  return null;
}

jest.mock("@/lib/observability", () => ({
  ...jest.requireActual("@/lib/observability"),
  addBreadcrumb: jest.fn(),
}));
jest.mock("@/lib/social/unseen-notifications", () => ({
  ...jest.requireActual("@/lib/social/unseen-notifications"),
  useWatchUnseenNotifications: () => mockUnseen,
}));
jest.mock("expo-router", () => ({ useNavigation: () => mockNavigation }));
jest.mock("expo-router/react-navigation", () => ({
  useRoute: () => mockTab,
  getFocusedRouteNameFromRoute: (tab: string) => tab,
}));
jest.mock("expo-router/native-tabs", () => {
  const { Text, View } = jest.requireActual("react-native");
  const Trigger = ({ children }: { children: ReactNode }) => (
    <View accessible accessibilityRole="tab">
      {children}
    </View>
  );
  return {
    NativeTabs: Object.assign(
      ({ children }: { children: ReactNode }) => (
        <View>
          <MockTabScreen />
          {children}
        </View>
      ),
      {
        BottomAccessory: ({ children }: { children: ReactNode }) => children,
        Trigger: Object.assign(Trigger, {
          Label: ({ children }: { children: string }) => <Text>{children}</Text>,
          Icon: () => null,
          Badge: ({ children }: { children: string }) => <Text>{children}</Text>,
        }),
      },
    ),
  };
});
jest.mock("@/lib/audio/use-listening", () => ({ useHasListeningTrack: () => mockListening }));
jest.mock("@/components/audio/mini-player", () => {
  const { Text } = jest.requireActual("react-native");
  return { MiniPlayer: () => <Text>Mini player</Text> };
});

it("badges only the Home tab with the unseen notification count, capped, and drops the badge at zero", async () => {
  mockUnseen = 12;
  await render(<TabsLayout />);
  const [home, scan, collection] = screen.getAllByRole("tab");
  expect(within(home).getByText("Home")).toBeOnTheScreen();
  expect(within(home).getByText("12")).toBeOnTheScreen();
  expect(within(scan).queryByText("12")).toBeNull();
  expect(within(collection).queryByText("12")).toBeNull();
  mockUnseen = 140;
  await screen.rerender(<TabsLayout />);
  expect(within(screen.getAllByRole("tab")[0]).getByText("99+")).toBeOnTheScreen();
  mockUnseen = 0;
  await screen.rerender(<TabsLayout />);
  expect(within(screen.getAllByRole("tab")[0]).queryByText(/\d/)).toBeNull();
});

it("records only changes to committed tab-bar and accessory configuration", async () => {
  jest.mocked(addBreadcrumb).mockClear();
  mockUnseen = 0;
  mockListening = false;
  mockHidden = false;
  await render(<TabsLayout />);
  mockUnseen = 12;
  await screen.rerender(<TabsLayout />);
  mockListening = true;
  await screen.rerender(<TabsLayout />);
  mockHidden = true;
  await screen.rerender(<TabsLayout />);
  mockListening = false;
  await screen.rerender(<TabsLayout />);
  mockHidden = false;
  await screen.rerender(<TabsLayout />);

  expect(jest.mocked(addBreadcrumb).mock.calls).toEqual([
    ["navigation.native_tabs.configuration", { tab_bar_hidden: false, audio_accessory_configured: false }],
    ["navigation.native_tabs.configuration", { tab_bar_hidden: false, audio_accessory_configured: true }],
    ["navigation.native_tabs.configuration", { tab_bar_hidden: true, audio_accessory_configured: false }],
    ["navigation.native_tabs.configuration", { tab_bar_hidden: false, audio_accessory_configured: false }],
  ]);
});

it("adds and removes the mini player under a page over Search only once the page is gone", async () => {
  mockHidden = false;
  mockListening = false;
  mockTab = "(search)";
  const pageAbove = (closing: boolean) =>
    act(() => mockTransitionEnd.forEach((listener) => listener({ data: { closing } })));
  await render(<TabsLayout />);
  for (const playing of [true, false]) {
    await pageAbove(true);
    mockListening = playing;
    await screen.rerender(<TabsLayout />);
    expect(screen.queryAllByText("Mini player")).toHaveLength(playing ? 0 : 1);
    await pageAbove(false);
    expect(screen.queryAllByText("Mini player")).toHaveLength(playing ? 1 : 0);
  }
  // The other tabs have it in place before the page above slides away.
  mockTab = "(home)";
  await pageAbove(true);
  mockListening = true;
  await screen.rerender(<TabsLayout />);
  expect(screen.getByText("Mini player")).toBeOnTheScreen();
});
