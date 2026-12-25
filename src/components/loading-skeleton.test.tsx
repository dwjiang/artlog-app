import { render, screen } from "@testing-library/react-native";
import { Text } from "react-native";

import { LoadingRing } from "./loading-ring";
import { LoadingSkeleton } from "./loading-skeleton";

it("announces what is loading and keeps the placeholder shapes from VoiceOver", async () => {
  await render(
    <LoadingSkeleton label="Loading visits…">
      <Text>shape</Text>
    </LoadingSkeleton>,
  );
  expect(screen.getByRole("progressbar", { name: "Loading visits…", busy: true })).toBeOnTheScreen();
  expect(screen.queryByText("shape")).toBeNull();
  expect(screen.getByText("shape", { includeHiddenElements: true })).toBeOnTheScreen();
});

it("announces the spinner under the label its screen gives it", async () => {
  await render(<LoadingRing accessibilityLabel="Identifying…" />);
  expect(screen.getByRole("progressbar", { name: "Identifying…", busy: true })).toBeOnTheScreen();
});
