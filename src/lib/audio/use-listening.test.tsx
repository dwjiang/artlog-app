import { act, render, screen } from "@testing-library/react-native";
import { Text } from "react-native";

import { openingFixture, researchFixture } from "@/shared/audio/guide-fixtures";

import { ListeningController, type AudioHandle, type Playback } from "./listening-controller";
import type { ListeningTrack } from "./narration";
import { ListeningContext, useHasListeningTrack, useListeningTracks } from "./use-listening";

let emit: (patch?: Partial<Playback>) => void = () => {};
const player: AudioHandle = {
  seekableDuration: 0,
  currentStatus: { currentTime: 0, duration: 100, playing: false, isLoaded: true, didJustFinish: false },
  play: jest.fn(),
  pause: jest.fn(),
  remove: jest.fn(),
  setPlaybackRate: jest.fn(),
  setActiveForLockScreen: jest.fn(),
  seekTo: jest.fn(async () => {}),
  addListener: (_event, callback) => {
    emit = (patch) =>
      callback({
        currentTime: 0,
        duration: 100,
        playing: true,
        isLoaded: true,
        didJustFinish: false,
        ...patch,
      });
    return { remove: jest.fn() };
  },
};
const renders = jest.fn();
function Dock() {
  const listening = useHasListeningTrack();
  renders();
  return <Text>{listening ? "Player docked" : "No player"}</Text>;
}

function WorkList() {
  const { current, queue } = useListeningTracks();
  renders();
  return <Text>{`Current: ${current?.work.title ?? "none"}. Queued: ${queue.length}.`}</Text>;
}
const track = (artworkId: string, title: string): ListeningTrack => ({
  work: { artworkId: artworkId as never, title, artist: "Artist", facts: researchFixture, opening: openingFixture },
});

it("re-renders what surrounds the player when a track loads, queues or clears, not on every position update", async () => {
  const controller = new ListeningController({
    render: async () => ({ uri: "file:///audio.mp3", sentences: [], renderId: "render-1", live: false }),
    cancel: jest.fn(),
    configure: async () => {},
    create: () => player,
  });
  await render(
    <ListeningContext value={controller}>
      <Dock />
      <WorkList />
    </ListeningContext>,
  );
  await act(async () => {
    await controller.play(track("a", "A"));
  });
  expect(screen.getByText("Player docked")).toBeOnTheScreen();
  const settled = renders.mock.calls.length;
  await act(async () => {
    emit();
    await Promise.resolve();
    emit({ currentTime: 1 });
    emit({ currentTime: 2 });
  });
  expect(controller.snapshot().position).toBe(2);
  expect(renders).toHaveBeenCalledTimes(settled);
  await act(async () => {
    controller.enqueue(track("b", "B"));
  });
  expect(screen.getByText("Current: A. Queued: 1.")).toBeOnTheScreen();
  await act(async () => {
    controller.stop();
  });
  expect(screen.getByText("No player")).toBeOnTheScreen();
  expect(screen.getByText("Current: none. Queued: 0.")).toBeOnTheScreen();
});
