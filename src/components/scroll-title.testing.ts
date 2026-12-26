import { fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactElement } from "react";
import { ScrollView, Text, type HostInstance, type TextInstance } from "react-native";

import { Gallery } from "@/constants/theme";

/**
 * Scrolls the heading of `view` under the 116 pt bar, expecting its title there from that point on, and back out. Native
 * layout puts the heading `top` pt down the scroll content; a `nested` one is laid out at the top of its own parent.
 */
export async function scrollTitleUnderBar(
  view: ReactElement,
  setOptions: jest.Mock,
  { title, top, height = 40, nested = true }: { title: string; top: number; height?: number; nested?: boolean },
) {
  const nativeScroll = {} as HostInstance;
  const scrollRef = jest.spyOn(ScrollView.prototype, "getNativeScrollRef").mockReturnValue(nativeScroll);
  const measure = jest
    .spyOn(Text.prototype as TextInstance, "measureLayout")
    .mockImplementation((relativeTo, onSuccess) => {
      if (relativeTo === nativeScroll) onSuccess(20, top, 362, height);
    });
  try {
    await render(view);
    const heading = await screen.findByRole("header", { name: title });
    await fireEvent(heading, "layout", { nativeEvent: { layout: { x: 0, y: nested ? 0 : top, width: 362, height } } });
    const scrollTo = (y: number) => fireEvent.scroll(heading, { nativeEvent: { contentOffset: { x: 0, y } } });
    const edge = top + height - 116;
    await scrollTo(-116);
    await scrollTo(edge - 1);
    expect(setOptions).toHaveBeenCalledWith({ title });
    expect(setOptions).not.toHaveBeenCalledWith({ headerTitleStyle: expect.anything() });
    await scrollTo(edge);
    expect(setOptions).toHaveBeenLastCalledWith({ headerTitleStyle: { color: Gallery.ink } });
    await scrollTo(-116);
  } finally {
    scrollRef.mockRestore();
    measure.mockRestore();
  }
}
