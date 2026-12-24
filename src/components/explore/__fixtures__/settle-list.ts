import { act, fireEvent, type screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

type HostElement = ReturnType<typeof screen.getByTestId>;

/**
 * Jest has no layout engine, so this gives a list its size and each cell its place, as the phone would, until the list
 * stops mounting more. Lists mount cells in timed batches, so it needs fake timers. Returns where each cell starts.
 */
export async function settleList(
  list: HostElement,
  viewport: { width: number; height: number },
  cellLength: (cell: HostElement) => number,
) {
  const { horizontal, contentContainerStyle } = list.props;
  const { gap = 0, paddingLeft = 0, paddingTop = 0 } = StyleSheet.flatten(contentContainerStyle);
  const starts: number[] = [];
  let next: number = horizontal ? paddingLeft : paddingTop;
  await fireEvent(list, "layout", { nativeEvent: { layout: { x: 0, y: 0, ...viewport } } });
  for (;;) {
    const cells = (list.children[0] as HostElement).children as HostElement[];
    const added = cells.filter((cell) => cell.props.onLayout).slice(starts.length);
    if (added.length === 0) return starts;
    for (const cell of added) {
      const length = cellLength(cell);
      const layout = horizontal ? { x: next, y: 0, width: length } : { x: 0, y: next, height: length };
      await fireEvent(cell, "layout", { nativeEvent: { layout: { ...viewport, ...layout } } });
      starts.push(next);
      next += length + gap;
    }
    await fireEvent(list, "contentSizeChange", horizontal ? next : viewport.width, horizontal ? viewport.height : next);
    await act(async () => jest.advanceTimersByTime(100));
  }
}
