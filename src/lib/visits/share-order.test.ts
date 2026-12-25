import { arrangeShareGrid } from "./share-order";

describe("arrangeShareGrid", () => {
  it("keeps a left-out artwork in its place and fills the other places in shared order", () => {
    expect(arrangeShareGrid(["a", "b", "c", "d"], ["d", "a", "c"], ["a", "b", "c", "d"])).toEqual(["d", "b", "a", "c"]);
  });

  it("drops artworks that left the visit and appends ones that joined it", () => {
    expect(arrangeShareGrid(["x", "a", "b"], ["b", "a"], ["a", "b", "c"])).toEqual(["b", "a", "c"]);
  });
});
