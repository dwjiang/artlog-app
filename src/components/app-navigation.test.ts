import path from "node:path";

import { getStateFromPath } from "expo-router/build/fork/getStateFromPath";
import { getNavigationConfig } from "expo-router/build/getLinkingConfig";
import { getExactRoutes } from "expo-router/build/getRoutes";
import { createSeededRootState } from "expo-router/build/global-state/createSeededNavigationState";
import { withLoadedLayouts } from "expo-router/build/layoutAnchor";
import { requireContext } from "expo-router/build/testing-library/context-stubs";
import type { PropsWithChildren } from "react";

jest.mock("./visits/visit-share-flow", () => ({
  VisitShareLayout: () => null,
}));
jest.mock("@/lib/widgets/widget-provider", () => ({
  WidgetProvider: ({ children }: PropsWithChildren) => children,
}));
jest.mock("@/lib/widgets/visit-activity-sync", () => ({ VisitActivitySync: () => null }));

const routes = getExactRoutes(requireContext(path.resolve(process.cwd(), "src/app")))!;
const config = getNavigationConfig(routes, true, { sitemap: true, notFound: true });

// Use the real route files, URL parser, and initial-state seeding (which adds layout anchors) without mounting
// native navigators.
function getRootState(url: string) {
  const state = withLoadedLayouts(() => createSeededRootState(getStateFromPath(url, config), routes));
  if (state instanceof Promise) throw new Error("Route layouts should load synchronously under Jest.");
  return state?.routes[0].state;
}

function getTabsState(path: string) {
  return getRootState(path)?.routes.find((route) => route.name === "(tabs)")?.state;
}

describe("App navigation", () => {
  it("opens Home at the root URL", () => {
    const tabs = getTabsState("/");
    expect(tabs?.routes[tabs.index ?? 0]).toMatchObject({
      name: "(home)",
      state: { routes: [{ name: "index" }] },
    });
  });

  it.each(["scan", "collection", "search"])("opens the %s tab at its own URL", (tab) => {
    const tabs = getTabsState(`/${tab}`);
    expect(tabs?.routes[tabs.index ?? 0]).toMatchObject({
      name: `(${tab})`,
      state: { routes: [{ name: tab }] },
    });
  });

  it.each(["settings", "widgets", "people", "create-profile", "artwork", "venue-picker", "queue", "visit-create"])(
    "keeps the tabs underneath a directly opened %s",
    (sheet) => {
      const root = getRootState(`/${sheet}`);
      expect(root?.routes.map((route) => route.name)).toEqual(["(tabs)", sheet]);
      expect(root?.index).toBe(1);
    },
  );

  it("opens sharing with its nested photo choice route", () => {
    const root = getRootState("/visit-share/demo/photos?saveId=painting");
    expect(root?.routes.map((route) => route.name)).toEqual(["(tabs)", "visit-share/[visitId]"]);
    expect(root?.routes[1]).toMatchObject({
      params: { visitId: "demo" },
      state: { routes: [{ name: "photos", params: { saveId: "painting" } }] },
    });
  });

  // Artwork and visit details open above whichever tab is active, so a scan never switches to Collection.
  it.each([
    ["journal/demo", "journal/[visitId]", { visitId: "demo" }],
    ["saved/painting?visitId=museum-visit", "saved/[savedId]", { savedId: "painting", visitId: "museum-visit" }],
    ["tag/monet", "tag/[tag]", { tag: "monet" }],
    ["result/demo", "result/[scanId]", { scanId: "demo" }],
    ["label/demo", "label/[scanId]", { scanId: "demo" }],
    ["visit/post-id", "visit/[postId]", { postId: "post-id" }],
    ["profile/profile-id", "profile/[profileId]", { profileId: "profile-id" }],
  ])("opens %s above the tabs instead of inside Collection", (path, name, params) => {
    const root = getRootState(`/${path}`);
    expect(root?.routes.map((route) => route.name)).toEqual(["(tabs)", name]);
    expect(root?.index).toBe(1);
    expect(root?.routes[1].params).toMatchObject(params);
    expect(getTabsState(`/${path}`)?.routes.find((route) => route.name === "(collection)")?.state).toBeUndefined();
  });
});
