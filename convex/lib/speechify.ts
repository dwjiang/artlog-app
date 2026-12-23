import { ConvexError } from "convex/values";
import { createParser } from "eventsource-parser";

import { base64ToBytes } from "./base64";

// The raw MP3 endpoint can close on a synthesis failure. Only the event stream confirms completion.
export function createSpeechStream(onAudio: (bytes: Uint8Array<ArrayBuffer>) => void) {
  const decoder = new TextDecoder();
  let complete = false;
  const parser = createParser({
    onEvent({ event, data }) {
      if (event === "speech.error") {
        throw new ConvexError({ code: "narration_provider_failed", reason: "bad_response" });
      }
      if (event !== "speech.chunk" && event !== "speech.done") return;
      const message: { type?: unknown; audio?: unknown; speech_marks?: unknown } = JSON.parse(data);
      if (complete || message?.type !== event) {
        throw new ConvexError({ code: "narration_provider_failed", reason: "invalid_output" });
      }
      if (event === "speech.done") {
        complete = true;
      } else if (typeof message.audio === "string") {
        onAudio(base64ToBytes(message.audio));
      } else if (message.audio !== undefined || !Array.isArray(message.speech_marks)) {
        throw new ConvexError({ code: "narration_provider_failed", reason: "invalid_output" });
      }
    },
  });
  return {
    push(bytes: Uint8Array) {
      parser.feed(decoder.decode(bytes, { stream: true }));
    },
    end() {
      parser.feed(decoder.decode());
      if (!complete) throw new ConvexError({ code: "narration_provider_failed", reason: "truncated" });
    },
  };
}
