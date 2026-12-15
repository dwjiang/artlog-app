import { useRef, useState } from "react";

import { MAX_UPLOAD_BYTES } from "../server/upload-limit.ts";
import { API } from "./api.ts";

// The app keeps library photos at this long side, so a smaller upload loses no detail it uses.
const UPLOAD_LONG_SIDE = 2560;

type Upload = { kind: "idle" } | { kind: "sending" } | { kind: "sent" } | { kind: "error"; message: string };

// Throws when the browser cannot decode the file, such as HEIC outside Safari.
async function fitForUpload(file: File): Promise<Blob> {
  if (file.size <= MAX_UPLOAD_BYTES) return file;
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, UPLOAD_LONG_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 });
}

/** Sends a judge's photo to their demo phone. Key it by session, so its status never outlives the phone it is for. */
export function PhotoUpload({ sessionId }: { sessionId: string | undefined }) {
  const [upload, setUpload] = useState<Upload>({ kind: "idle" });
  const fileInput = useRef<HTMLInputElement>(null);

  async function sendPhoto(file: File | undefined) {
    if (!file || !sessionId) return;
    setUpload({ kind: "sending" });
    try {
      const photo = await fitForUpload(file).catch(() => {
        throw new Error(`This photo is over ${MAX_UPLOAD_BYTES / 1024 / 1024} MB. Try a JPEG or a smaller photo.`);
      });
      const res = await fetch(`${API}/sessions/${sessionId}/photos`, {
        method: "POST",
        headers: { "Content-Type": photo.type || "application/octet-stream" },
        body: photo,
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string };
        throw new Error(body.message ?? "The photo could not reach your iPhone.");
      }
      setUpload({ kind: "sent" });
    } catch (error) {
      setUpload({ kind: "error", message: error instanceof Error ? error.message : String(error) });
    }
  }

  return (
    <>
      <div className="upload">
        <button
          type="button"
          className="secondary"
          disabled={!sessionId || upload.kind === "sending"}
          onClick={() => fileInput.current?.click()}
        >
          {upload.kind === "sending" ? "Sending…" : "Upload a photo"}
        </button>
        <span className="caption">Uploads go only to your demo iPhone.</span>
      </div>
      <input
        ref={fileInput}
        type="file"
        accept="image/jpeg,image/png,image/heic"
        hidden
        onChange={(event) => {
          void sendPhoto(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      <p className="upload-status" role="status">
        {upload.kind === "sent"
          ? "Added. On the iPhone, tap Photos on the Scan tab; it’s under Your photos."
          : upload.kind === "error"
            ? upload.message
            : ""}
      </p>
    </>
  );
}
