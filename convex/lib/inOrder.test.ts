import { expect, it, vi } from "vitest";

import { inOrder } from "./inOrder";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function collect<R>(results: AsyncGenerator<R>): Promise<R[]> {
  const all: R[] = [];
  for await (const result of results) all.push(result);
  return all;
}

it.each([0, 1, 8, 9, 100])("yields %i results in the order of the items, at most eight under way", async (count) => {
  const items = Array.from({ length: count }, (_, i) => i);
  let running = 0;
  let most = 0;
  const results = inOrder(items, async (item) => {
    running++;
    most = Math.max(most, running);
    await wait((count - item) % 4);
    running--;
    return item * 2;
  });
  expect(await collect(results)).toEqual(items.map((item) => item * 2));
  expect(most).toBe(Math.min(count, 8));
});

it("yields what came before a failure, then throws the first one in order", async () => {
  const work = vi.fn<(item: number) => Promise<number>>(async (item: number) => {
    if (item === 4) throw new Error("late but first in order");
    if (item === 6) throw new Error("early but later in order");
    await wait(3);
    return item;
  });
  const seen: number[] = [];
  await expect(async () => {
    for await (const item of inOrder([1, 2, 3, 4, 5, 6, 7, 8, 9], work)) seen.push(item);
  }).rejects.toThrow("late but first in order");
  expect(seen).toEqual([1, 2, 3]);
  expect(work).not.toHaveBeenCalledWith(9);
});

it("hides a failure behind the point where the caller stops, and starts nothing more", async () => {
  const work = vi.fn<(item: number) => Promise<number>>(async (item: number) => {
    if (item === 3) throw new Error("never reached");
    return item;
  });
  for await (const item of inOrder([1, 2, 3, 4, 5, 6, 7, 8, 9], work)) if (item === 2) break;
  await wait(1);
  expect(work).toHaveBeenCalledTimes(8);
});
