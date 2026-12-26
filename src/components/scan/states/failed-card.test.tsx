import { render, screen } from "@testing-library/react-native";

import { FailedCard, RETRY_BUTTON } from "./failed-card";

it("offers no retry for a scan whose photo is not on this phone", async () => {
  await render(<FailedCard error="scan_not_found" />);
  expect(screen.getByText("The server no longer has this scan.")).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: RETRY_BUTTON })).toBeNull();
});
