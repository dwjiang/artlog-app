import { fireEvent, render, screen } from "@testing-library/react-native";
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

  const renderShelf = (count: number) =>
    render(
      <ExploreShelf
        testID="shelf"
        itemWidth={264}
        data={Array.from({ length: count }, (_, index) => `Museum ${index}`)}
        keyExtractor={(item) => item}
        renderItem={({ item }) => <View accessible accessibilityLabel={item} style={{ width: 264 }} />}
      />,
    );
  const settleShelf = (width: number) =>
    settleList(screen.getByTestId("shelf"), { width, height: 220 }, (cell) =>
      cell.children.reduce(
        (sum, child) => sum + (typeof child === "string" ? 0 : Number(StyleSheet.flatten(child.props.style).width)),
        0,
      ),
    );

  // Ten screens ahead end between two tiles on a 402 pt iPhone 17 Pro, and two screens ahead do at 372 pt.
  it.each([372, 402])("draws only the nearby items of a long shelf %i pt wide, 12 pt apart", async (width) => {
    await renderShelf(200);

    const { starts } = await settleShelf(width);

    expect(screen.getAllByLabelText(/^Museum /).length).toBeLessThan(10);
    expect(starts.slice(0, 4)).toEqual([16, 292, 568, 844]);
  });

  it("scrolls on to the last item of a long shelf, each in its place", async () => {
    await renderShelf(40);
    let { starts, length } = await settleShelf(402);

    // A list only knows how long it is as far as it has drawn, so each scroll to its end can add more.
    for (let end = 0; end < length;) {
      end = length;
      await fireEvent.scroll(screen.getByTestId("shelf"), {
        nativeEvent: {
          contentOffset: { x: end - 402, y: 0 },
          contentSize: { width: end, height: 220 },
          layoutMeasurement: { width: 402, height: 220 },
        },
      });
      ({ starts, length } = await settleShelf(402));
    }

    expect(screen.getByLabelText("Museum 39")).toBeOnTheScreen();
    expect(starts.at(-1)).toBe(16 + 39 * 276);
  });
});
