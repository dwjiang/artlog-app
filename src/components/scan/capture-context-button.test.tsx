import { render, screen } from "@testing-library/react-native";

import { CaptureContextButton } from "./capture-context-button";

jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
jest.mock("expo-router", () => ({
  useFocusEffect: (callback: () => void) => jest.requireActual("react").useEffect(callback, [callback]),
  router: { push: jest.fn() },
}));
jest.mock("@/lib/venue/venue-db", () => ({ venueMetadataForIds: jest.fn() }));

it("names a capture without a visit in both variants", async () => {
  const view = await render(<CaptureContextButton capture={{ photoPath: "photo.jpg" }} />);
  expect(await screen.findByRole("button", { name: "No visit · Change" })).toBeOnTheScreen();
  await view.rerender(<CaptureContextButton capture={{ photoPath: "photo.jpg" }} variant="row" />);
  expect(await screen.findByRole("button", { name: "Visit: None · Change" })).toBeOnTheScreen();
});
