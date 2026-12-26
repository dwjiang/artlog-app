import { render } from "@testing-library/react-native";

import { NameArt, PictureFlight } from "./welcome-name-art";

jest.mock("react-native-worklets", () => jest.requireActual("react-native-worklets/lib/module/mock"));
jest.mock("react-native-reanimated", () => ({
  ...jest.requireActual("react-native-reanimated/mock"),
  cubicBezier: () => "ease-out",
}));

const picture = { photoUrl: "file:///cache/me.jpg" };
const rect = { left: 0, top: 0, width: 72, height: 72 };

it.each([
  ["on the canvas", <NameArt key="art" stage={{ width: 390, sheet: 400, header: 100 }} picture={picture} />],
  ["flying to the avatar", <PictureFlight key="flight" picture={picture} from={rect} to={rect} onLanded={() => {}} />],
])("keeps the visitor's own photo %s out of the image disk cache", async (_place, art) => {
  const { container } = await render(art);
  // The art is decorative, so its picture has no role or label to find it by.
  const photos = container.queryAll(({ props }) => JSON.stringify(props.source)?.includes(picture.photoUrl));
  expect(photos.map(({ props }) => props.cachePolicy)).toEqual(["memory"]);
});
