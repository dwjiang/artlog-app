import { render, screen } from "@testing-library/react-native";
import { StyleSheet, Text, View } from "react-native";

import { settleList } from "./__fixtures__/settle-list";
import { ExploreShelf, shelfSnapProps } from "./explore-section";

describe("shelf snapping", () => {
  it("stops one item and its gap apart, quickly, at each item's leading edge", () => {
    expect(shelfSnapProps(216)).toEqual({ snapToInterval: 228, snapToAlignment: "start", decelerationRate: "fast" });
    expect(shelfSnapProps(264).snapToInterval).toBe(276);
  });

  it("snaps a shelf at the width of its items", async () => {
    await render(
      <ExploreShelf
        testID="shelf"
        itemWidth={216}
        data={["a", "b"]}
        keyExtractor={(item) => item}
        renderItem={({ item }) => <Text>{item}</Text>}
      />,
    );

    expect(screen.getByTestId("shelf")).toHaveProp("snapToInterval", 228);
    expect(screen.getByTestId("shelf")).toHaveProp("decelerationRate", "fast");
    expect(screen.getByTestId("shelf")).toHaveProp("horizontal", true);
  });
});

describe("shelf rendering", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  // Ten screens ahead end between two tiles on a 402 pt iPhone 17 Pro, and two screens ahead do at 372 pt.
  it.each([372, 402])("draws only the nearby items of a long shelf %i pt wide, 12 pt apart", async (width) => {
    await render(
      <ExploreShelf
        testID="shelf"
        itemWidth={264}
        data={Array.from({ length: 200 }, (_, index) => `Museum ${index}`)}
        keyExtractor={(item) => item}
        renderItem={({ item }) => <View accessible accessibilityLabel={item} style={{ width: 264 }} />}
      />,
    );

    const starts = await settleList(screen.getByTestId("shelf"), { width, height: 220 }, (cell) =>
      cell.children.reduce(
        (sum, child) => sum + (typeof child === "string" ? 0 : Number(StyleSheet.flatten(child.props.style).width)),
        0,
      ),
    );

    expect(screen.getAllByLabelText(/^Museum /).length).toBeLessThan(10);
    expect(starts.slice(0, 4)).toEqual([16, 292, 568, 844]);
  });
});
