import { render, screen } from "@testing-library/react-native";

import { IDENTIFYING_TITLE, LABEL_NOW, WAITING_TITLE, WaitingForSignalCard } from "./waiting-for-signal-card";

const handlers = { onLabel: jest.fn() };
beforeEach(() => jest.clearAllMocks());

it("reads as identifying while the scan is in flight and keeps the label handy", async () => {
  await render(<WaitingForSignalCard status="identifying" {...handlers} />);
  expect(screen.getByLabelText(IDENTIFYING_TITLE)).toBeOnTheScreen();
  expect(screen.queryByText(WAITING_TITLE)).toBeNull();
  expect(screen.getByRole("button", { name: LABEL_NOW })).toBeOnTheScreen();
});
