import { fireEvent, render, screen } from "@testing-library/react-native";

import { PageFooter, UnavailableState } from "./social-state";

const mockDismissTo = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ dismissTo: mockDismissTo }) }));
const loadMore = jest.fn();
const refresh = jest.fn();
const pager = { loading: false, done: false, canLoadMore: false, count: 0, loadMore, refresh };
beforeEach(() => jest.clearAllMocks());

it("leaves a page that is gone for the Home already underneath it", async () => {
  await render(<UnavailableState title="Visit unavailable." detail="This visit is no longer shared with you." />);
  await fireEvent.press(screen.getByRole("button", { name: "Back to Home" }));
  expect(mockDismissTo).toHaveBeenCalledWith("/");
});

it("retries a pager whose server cannot advance", async () => {
  await render(<PageFooter {...pager} count={2} />);
  await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
  expect(refresh).toHaveBeenCalledTimes(1);
});

it("leaves a refresh of delivered pages to the pull-to-refresh spinner", async () => {
  const view = await render(<PageFooter {...pager} loading refreshing count={3} />);
  expect(screen.queryByRole("progressbar")).toBeNull();
  await view.rerender(<PageFooter {...pager} loading count={3} />);
  expect(screen.getByRole("progressbar", { name: "Loading visits…" })).toBeOnTheScreen();
});
