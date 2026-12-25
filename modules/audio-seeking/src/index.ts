import { requireNativeModule } from "expo";
import type { AudioPlayer } from "expo-audio";

/** An MP3 of known length that a player can start on while its bytes are still being appended. */
export type GuideStream = {
  append(bytes: Uint8Array): void;
  attach(player: AudioPlayer): void;
  /** Takes the guide out of its player and frees it; neither can play it again. */
  detach(player: AudioPlayer): void;
};
type AudioSeeking = {
  seekableDuration(player: AudioPlayer): number;
  GuideStream: new (length: number) => GuideStream;
};
let native: AudioSeeking | undefined;
const audioSeeking = () => (native ??= requireNativeModule<AudioSeeking>("AudioSeeking"));

export function seekableDuration(player: AudioPlayer) {
  return audioSeeking().seekableDuration(player);
}

export function createGuideStream(length: number): GuideStream {
  return new (audioSeeking().GuideStream)(length);
}
