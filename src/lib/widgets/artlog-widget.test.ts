import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

import { createWidget } from "expo-widgets";

import { widgetPresentation } from "./widget-layout";
import { defaultWidgetSettings } from "./widget-settings";
import "./artlog-widget";

jest.mock("expo-widgets", () => ({
  createWidget: jest.fn(() => ({ reload: jest.fn() })),
}));

// Expo builds this bundle during the Xcode build. A clean npm install only has its sources.
function buildWidgetRuntime() {
  const build = require.resolve("expo-widgets/scripts/build-bundle.mjs");
  fs.mkdirSync(".context/tmp", { recursive: true });
  const directory = fs.mkdtempSync(".context/tmp/widget-");
  const bundle = path.resolve(directory, "ExpoWidgets.bundle");
  try {
    execFileSync(process.execPath, [build, process.cwd(), "ios", bundle]);
    return fs.readFileSync(bundle, "utf8");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

it("renders the serialized component in the actual isolated widget runtime", () => {
  const layout = jest.mocked(createWidget).mock.calls[0][1] as unknown as string;
  expect(typeof layout).toBe("string");
  const runtime = vm.createContext({});
  vm.runInContext(buildWidgetRuntime(), runtime);
  runtime.__expoWidgetLayout = vm.runInContext(`(${layout})`, runtime);
  const props = widgetPresentation(
    {
      id: "painting",
      title: "Water Lilies",
      artist: "Claude Monet",
      paths: [],
      uri: "file:///painting.jpg",
      aspect: 1,
      museum: "Orangerie",
      visitedOn: "2026-09-08",
      visitId: "paris",
    },
    { ...defaultWidgetSettings, color: "sage" },
  );
  const render = (family: string, width: number) =>
    JSON.stringify(
      runtime.__expoWidgetRender(props, {
        widgetFamily: family,
        width,
        height: 158,
      }),
    );
  const small = render("systemSmall", 158);
  const medium = render("systemMedium", 334);
  for (const tree of [small, medium]) {
    expect(tree).not.toContain("RedBoxView");
    expect(tree).toContain("file:///painting.jpg");
    expect(tree).toContain("artlog://saved/painting?visitId=paris");
    expect(tree).toContain(props.background);
    expect(JSON.parse(tree).props.modifiers).toContainEqual(expect.objectContaining({ $type: "dynamicTypeSize" }));
  }
  expect(small).not.toContain("TextView");
  expect(medium).toContain("TextView");
  expect(medium).toContain("Visited Sep 8, 2026");
});
