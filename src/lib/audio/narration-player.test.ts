import { createAudioPlayer } from "expo-audio";

import { createNarrationPlayer } from "./narration-player";

jest.mock("expo-audio", () => ({ createAudioPlayer: jest.fn() }));

function audioPlayer() {
  const player = { remove: jest.fn() };
  jest.mocked(createAudioPlayer).mockReturnValue(player as never);
  return player;
}

const guideStream = () => ({ append: jest.fn(), attach: jest.fn(), detach: jest.fn() });

it("frees an arriving guide's sound as soon as its player is removed", () => {
  const player = audioPlayer();
  const stream = guideStream();
  const handle = createNarrationPlayer("file:///guide.mp3", stream);
  expect(createAudioPlayer).toHaveBeenCalledWith(null, expect.anything());
  expect(stream.attach).toHaveBeenCalledWith(player);
  expect(stream.detach).not.toHaveBeenCalled();

  handle.remove();
  expect(stream.detach).toHaveBeenCalledWith(player);
  expect(player.remove).toHaveBeenCalled();
});

it("plays a saved guide from its file", () => {
  audioPlayer();
  createNarrationPlayer("file:///guide.mp3");
  expect(createAudioPlayer).toHaveBeenCalledWith("file:///guide.mp3", expect.anything());
});
