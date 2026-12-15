import { fireEvent, render, screen } from "@testing-library/react-native";

import { PageFooter } from "./social-state";

jest.mock("expo-router", () => ({ useRouter: () => ({ dismissAll: jest.fn(), navigate: jest.fn() }) }));
const loadMore = jest.fn();
const refresh = jest.fn();
const pager = { loading: false, done: false, canLoadMore: false, count: 0, loadMore, refresh };
beforeEach(() => jest.clearAllMocks());

it("offers nothing to retry for a pager that was never asked to read", async () => {
  await render(<PageFooter {...pager} skipped />);
  expect(screen.queryByRole("button")).toBeNull();
});

it("retries a pager whose server cannot advance, and loads the next page when it can", async () => {
  const view = await render(<PageFooter {...pager} count={2} />);
  await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
  expect(refresh).toHaveBeenCalledTimes(1);
  await view.rerender(<PageFooter {...pager} count={2} canLoadMore />);
  await fireEvent.press(screen.getByRole("button", { name: "More visits" }));
  expect(loadMore).toHaveBeenCalledTimes(1);
});

it("leaves a refresh of delivered pages to the pull-to-refresh spinner", async () => {
  const view = await render(<PageFooter {...pager} loading refreshing count={3} />);
  expect(screen.queryByRole("progressbar")).toBeNull();
  await view.rerender(<PageFooter {...pager} loading count={3} />);
  expect(screen.getByRole("progressbar", { name: "Loading visits…" })).toBeOnTheScreen();
});
