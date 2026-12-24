import { act, fireEvent, type screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

type HostElement = ReturnType<typeof screen.getByTestId>;

/**
 * Jest has no layout engine, so this gives a list its size and each cell its place, as the phone would, until the list
 * stops mounting more. Lists mount cells in timed batches, so it needs fake timers. Returns where each mounted cell
 * starts and how long the content is.
 */
export async function settleList(
  list: HostElement,
  viewport: { width: number; height: number },
  cellLength: (cell: HostElement) => number,
) {
  const { horizontal, contentContainerStyle } = list.props;
  const { gap = 0, paddingLeft = 0, paddingTop = 0 } = StyleSheet.flatten(contentContainerStyle);
  await fireEvent(list, "layout", { nativeEvent: { layout: { x: 0, y: 0, ...viewport } } });
  for (let placed: number[] | undefined; ;) {
    const starts: number[] = [];
    let next: number = horizontal ? paddingLeft : paddingTop;
    for (const child of (list.children[0] as HostElement).children as HostElement[]) {
      if (child.props.onLayout) {
        const length = cellLength(child);
        const layout = horizontal ? { x: next, y: 0, width: length } : { x: 0, y: next, height: length };
        await fireEvent(child, "layout", { nativeEvent: { layout: { ...viewport, ...layout } } });
        starts.push(next);
        next += length + gap;
      } else {
        // A spacer, holding the place of cells that are not mounted. Its size is negative, which layout ignores, while
        // the cells before it are unmeasured.
        const { width, height } = StyleSheet.flatten(child.props.style);
        next += Math.max(0, horizontal ? width : height) + gap;
      }
    }
    await fireEvent(list, "contentSizeChange", horizontal ? next : viewport.width, horizontal ? viewport.height : next);
    await act(async () => jest.advanceTimersByTime(100));
    if (placed?.join() === starts.join()) return { starts, length: next };
    placed = starts;
  }
}
