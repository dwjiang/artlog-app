import { SPEECH_BYTES_PER_SECOND } from "@/shared/audio/speech";

import { createGuideStream, type GuideStream } from "../../../modules/audio-seeking/src";

/** Where the listener starts, and how fast they listen. */
export type ListeningFrom = { position: number; rate: number };

// Chosen on recorded cellular links: rides out most gaps in the signal, yet arrives in a second or two.
const HEAD_START_SECONDS = 8;
// A connection's first seconds promise little about the rest, so only half their speed is counted on.
const COUNTED_SPEED = 0.5;

/** A guide's audio as its one download brings it, which can play before all of it is here. */
export class ArrivingGuide {
  received = 0;
  /** The whole file's size, once the server has said it. */
  length?: number;
  /** Someone started listening while this was still arriving. */
  heard = false;
  /** Why the last attempt to continue the download failed; unset while one is connected. */
  failure?: unknown;
  /** The download is over, finished or given up. */
  ended = false;
  private chunks: Uint8Array[] = [];
  private measured?: { since: number; received: number };
  private waiting?: { from: ListeningFrom; start: () => void };
  private stream?: GuideStream;

  /** Continues from what an `earlier` download of the same recording left behind. */
  constructor(
    readonly renderId: string,
    earlier?: ArrivingGuide,
  ) {
    if (earlier?.renderId !== renderId) return;
    this.received = earlier.received;
    this.length = earlier.length;
    this.chunks = [...earlier.chunks];
  }

  get complete() {
    return this.length !== undefined && this.received >= this.length;
  }

  /** Nothing more will come, so nobody can start listening ahead of the rest. */
  end() {
    this.ended = true;
    this.heard = false;
  }

  add(bytes: Uint8Array) {
    this.chunks.push(bytes);
    this.received += bytes.byteLength;
    // More bytes than declared, as from a compressed reply, leave the size unknown rather than reached.
    if (this.length !== undefined && this.received > this.length) this.length = undefined;
    this.stream?.append(bytes);
    this.measured ??= { since: Date.now(), received: this.received };
    this.startIfReady();
  }

  bytes() {
    const bytes = new Uint8Array(this.received);
    let offset = 0;
    for (const chunk of this.chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  }

  /** Resolves once the listener should reach the end without catching up with the download. */
  playable(from: ListeningFrom) {
    return new Promise<void>((resolve) => {
      this.waiting = { from, start: resolve };
      this.startIfReady();
    });
  }

  /** What the player reads: everything so far, and the rest as it comes. */
  open(): GuideStream {
    if (!this.stream) {
      this.stream = createGuideStream(this.length ?? this.received);
      for (const chunk of this.chunks) this.stream.append(chunk);
    }
    return this.stream;
  }

  private startIfReady() {
    if (!this.waiting || this.ended || this.length === undefined) return;
    const { from, start } = this.waiting;
    const played = from.position * SPEECH_BYTES_PER_SECOND;
    const pace = from.rate * SPEECH_BYTES_PER_SECOND;
    const seconds = this.measured ? (Date.now() - this.measured.since) / 1000 : 0;
    const speed = this.measured && seconds > 0 ? (this.received - this.measured.received) / seconds : 0;
    // Bytes that must be here already for the rest, at the speed counted on, to stay ahead until the end.
    const ahead = (this.length - played) * (1 - (COUNTED_SPEED * speed) / pace);
    if (this.received < Math.min(this.length, played + Math.max(HEAD_START_SECONDS * pace, ahead))) return;
    this.waiting = undefined;
    this.heard = true;
    start();
  }
}
