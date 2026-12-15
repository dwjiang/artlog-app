import { render, screen } from "@testing-library/react-native";
import type { ReactNode } from "react";

import TabsLayout from "@/app/(tabs)/_layout";
import { useHideTabBar } from "@/components/tab-bar-visibility";

const mockScreens = { wall: false, other: false };

function MockScreen({ name }: { name: keyof typeof mockScreens }) {
  useHideTabBar(mockScreens[name]);
  return null;
}

jest.mock("expo-router/native-tabs", () => {
  const { Text, View } = jest.requireActual("react-native");
  return {
    NativeTabs: Object.assign(
      ({ hidden }: { hidden: boolean }) => (
        <View>
          <MockScreen name="wall" />
          <MockScreen name="other" />
          {!hidden && <Text>Tab bar</Text>}
        </View>
      ),
      {
        BottomAccessory: () => null,
        Trigger: Object.assign(({ children }: { children: ReactNode }) => children, {
          Label: () => null,
          Icon: () => null,
          Badge: () => null,
        }),
      },
    ),
  };
});
jest.mock("@/lib/observability", () => ({
  ...jest.requireActual("@/lib/observability"),
  addBreadcrumb: jest.fn(),
}));
jest.mock("@/lib/social/unseen-notifications", () => ({
  ...jest.requireActual("@/lib/social/unseen-notifications"),
  useWatchUnseenNotifications: () => 0,
}));
jest.mock("@/lib/audio/use-listening", () => ({ useHasListeningTrack: () => false }));
jest.mock("@/components/audio/mini-player", () => ({ MiniPlayer: () => null }));

it("keeps the tab bar hidden until every screen hiding it lets go", async () => {
  await render(<TabsLayout />);
  expect(screen.getByText("Tab bar")).toBeOnTheScreen();

  mockScreens.wall = true;
  await screen.rerender(<TabsLayout />);
  expect(screen.queryByText("Tab bar")).toBeNull();

  mockScreens.other = true;
  await screen.rerender(<TabsLayout />);
  mockScreens.wall = false;
  await screen.rerender(<TabsLayout />);
  expect(screen.queryByText("Tab bar")).toBeNull();

  mockScreens.other = false;
  await screen.rerender(<TabsLayout />);
  expect(screen.getByText("Tab bar")).toBeOnTheScreen();
});

it("leaves the tab bar hidden when a screen that is not hiding it renders again", async () => {
  mockScreens.wall = true;
  mockScreens.other = false;
  await render(<TabsLayout />);
  expect(screen.queryByText("Tab bar")).toBeNull();
  await screen.rerender(<TabsLayout />);
  expect(screen.queryByText("Tab bar")).toBeNull();
});
