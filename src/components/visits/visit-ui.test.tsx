import { render, screen } from "@testing-library/react-native";

import type { SavedWork } from "@/db/schema";

import { ArtworkPreviews } from "./visit-ui";

jest.mock("@/components/collection/saved-work-image", () => ({
  SavedWorkImage: ({ title, syncing }: { title: string; syncing?: boolean }) => {
    const { View } = jest.requireActual("react-native");
    return (
      <View accessible accessibilityRole="image" accessibilityLabel={title} accessibilityState={{ busy: !!syncing }} />
    );
  },
}));

it("has VoiceOver read the artworks past the limit as a count, not as the badge's plus sign", async () => {
  const work = { owner: "me", localId: "garden", title: "Garden" } as SavedWork;
  const works = ["garden", "river", "bridge", "pond", "tower"].map((localId) => ({ ...work, localId }));
  const view = await render(<ArtworkPreviews works={works} />);
  expect(screen.getByText("+2")).toBeOnTheScreen();
  expect(screen.getByLabelText("2 more artworks")).toHaveProp("accessible", true);
  await view.rerender(<ArtworkPreviews works={works.slice(1)} />);
  expect(screen.getByLabelText("1 more artwork")).toHaveProp("accessible", true);
});

it("reports a crop the account holds but this phone has not downloaded as syncing", async () => {
  const work = {
    owner: "me",
    localId: "garden",
    title: "Garden",
    cropPath: null,
  } as SavedWork;
  await render(
    <ArtworkPreviews
      works={[
        { ...work, cropStorageId: "cloud-crop" as SavedWork["cropStorageId"] },
        { ...work, localId: "river", title: "River" },
      ]}
    />,
  );
  expect(screen.getByRole("image", { name: "Garden" })).toBeBusy();
  expect(screen.getByRole("image", { name: "River" })).not.toBeBusy();
});
