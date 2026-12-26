import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { getFunctionName } from "convex/server";
import { useEffect } from "react";
import { Pressable, Text } from "react-native";

import { guideFixture, openingFixture, researchFixture } from "@/shared/audio/guide-fixtures";

import { ListeningProvider } from "./listening-provider";
import { rememberedGuide } from "./remembered-guide";
import { useListening } from "./use-listening";

// The app runs this file through the React Compiler and Jest does not. The compiler caches by what a value reads, not
// by the dependencies a memo lists, which decides who gets a new player.
jest.mock("./listening-provider", () => {
  const { transformFileSync } = jest.requireActual<typeof import("@babel/core")>("@babel/core");
  const { compileFunction } = jest.requireActual<typeof import("node:vm")>("node:vm");
  const filename = require.resolve("./listening-provider");
  const { code } = transformFileSync(filename, {
    caller: { name: "babel-jest", supportsReactCompiler: true } as never,
  })!;
  if (!code?.includes("react/compiler-runtime")) throw new Error("The React Compiler skipped the provider");
  const module = { exports: {} };
  compileFunction(code, ["require", "module", "exports"], { filename })(require, module, module.exports);
  return module.exports;
});
jest.mock("@/db/client");
let mockOwner = "device:one";
const mockCancel = jest.fn();
const mockMounted = jest.fn();
jest.mock("@/lib/account/owner-store", () => ({
  useLocalOwner: () => mockOwner,
}));
jest.mock("expo-audio", () => ({
  createAudioPlayer: jest.fn(),
  setAudioModeAsync: async () => {},
}));
const mockGenerate = jest.fn();
const mockClient = { query: jest.fn() };
jest.mock("convex/react", () => ({ useAction: () => mockGenerate, useConvex: () => mockClient }));
const mockCreateRenderer = jest.fn((..._server: unknown[]) => ({
  render: () => new Promise(() => {}),
  cancel: () => mockCancel(),
}));
jest.mock("./narration-renderer", () => ({
  createNarrationRenderer: (...server: unknown[]) => mockCreateRenderer(...server),
  cachedNarrationUri: (renderId: string) => `file:///cache/narration/${renderId}.mp3`,
}));
function Screen() {
  const audio = useListening();
  useEffect(() => {
    mockMounted();
  }, []);
  return (
    <>
      <Text>{audio.current?.work.title ?? "No playback"}</Text>
      <Text>{`${audio.history.length} in History`}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Listen"
        onPress={() =>
          void audio.controller.play({
            work: {
              artworkId: "one" as never,
              title: "First owner’s artwork",
              artist: "Artist",
              opening: "This is First owner’s artwork, by Artist. Its date is unknown.",
              savedId: "private-id",
              facts: [
                {
                  id: "f1",
                  sourceUrl: "https://museum.example/work",
                  sourceLabel: "Museum",
                },
              ],
            },
          })
        }
      />
    </>
  );
}

it("readies the guide up next with a query, which cannot pay for one, never with the paid render", async () => {
  await render(<ListeningProvider>{null}</ListeningProvider>);
  const lookUp = mockCreateRenderer.mock.lastCall![1] as (artwork: object) => unknown;
  lookUp({ artworkId: "next" });
  expect(mockGenerate).not.toHaveBeenCalled();
  expect(mockClient.query).toHaveBeenCalledTimes(1);
  const [asked, args] = mockClient.query.mock.lastCall!;
  expect([getFunctionName(asked), args]).toEqual(["narration:finished", { artworkId: "next" }]);
});

it.each([
  ["a play has it rendered", 0, (guide: object) => mockGenerate.mockResolvedValue(guide)],
  ["it is readied ahead of its turn", 1, (guide: object) => mockClient.query.mockResolvedValue(guide)],
])("remembers a guide for later starts offline when %s with its artwork closed", async (_when, server, answer) => {
  const artworkId = `work-${server}` as never;
  answer({
    uri: "https://example.test/audio",
    renderId: "render-1",
    sentences: guideFixture,
    live: false,
    facts: researchFixture,
    researchUpdatedAt: 5,
  });
  await render(<ListeningProvider>{null}</ListeningProvider>);
  const ask = mockCreateRenderer.mock.lastCall![server] as (artwork: object) => Promise<unknown>;
  expect(await ask({ artworkId })).toMatchObject({ renderId: "render-1" });
  expect(rememberedGuide(artworkId)).toEqual({
    facts: researchFixture,
    researchUpdatedAt: 5,
    opening: openingFixture,
    renderId: "render-1",
  });
});

it("clears private playback and pending synthesis when the owner changes without remounting navigation", async () => {
  const view = await render(
    <ListeningProvider>
      <Screen />
    </ListeningProvider>,
  );
  await fireEvent.press(screen.getByRole("button", { name: "Listen" }));
  expect(screen.getByText("First owner’s artwork")).toBeOnTheScreen();
  await act(async () => {
    mockOwner = "account:two";
  });
  await view.rerender(
    <ListeningProvider>
      <Screen />
    </ListeningProvider>,
  );
  expect(screen.getByText("No playback")).toBeOnTheScreen();
  expect(screen.getByText("0 in History")).toBeOnTheScreen();
  expect(mockCancel).toHaveBeenCalled();
  // A screen that stayed mounted, such as the tabs with their mini player, follows the next owner's playback too.
  await fireEvent.press(screen.getByRole("button", { name: "Listen" }));
  expect(screen.getByText("First owner’s artwork")).toBeOnTheScreen();
  expect(mockMounted).toHaveBeenCalledTimes(1);
});
