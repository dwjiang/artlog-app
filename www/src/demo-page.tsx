import { defaultRemoteControlAssets, RemoteControl } from "@limrun/ui";
import { QRCodeSVG } from "qrcode.react";
import { useEffect, useRef, useState, type ComponentProps, type FormEvent } from "react";

import appIcon from "../media/app-icon.png";
import { API } from "./api.ts";
import { PaintingPicker } from "./painting-picker.tsx";
import { usePhoneNarration } from "./phone-narration.ts";
import { PhotoUpload } from "./photo-upload.tsx";
import { responseError } from "./response-error.ts";
import { stopSession } from "./stop-session.ts";

const APP_STORE_URL = "https://apps.apple.com/app/id6815466893";
const REPO_URL = "https://github.com/dwjiang/artlog-app";
const MET_OPEN_ACCESS_URL = "https://www.metmuseum.org/art/collection";
const STOP_ATTEMPTS = 3;

function ExternalLink(props: ComponentProps<"a">) {
  return <a {...props} target="_blank" rel="noopener noreferrer" />;
}

type Session = { id: string; endpointWebSocketUrl: string; streamToken: string };
type Phase =
  | { kind: "idle" }
  | { kind: "starting" }
  | { kind: "live"; session: Session }
  | { kind: "ended" }
  | { kind: "error"; message: string };

export function DemoPage() {
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [codeRequired, setCodeRequired] = useState(false);
  const [code, setCode] = useState("");
  // One signaling session per page load; a new value would restart the stream.
  const [viewerId] = useState(() => `viewer-${crypto.randomUUID()}`);
  const liveId = phase.kind === "live" ? phase.session.id : undefined;
  const narration = useRef<HTMLAudioElement>(null);
  usePhoneNarration(narration, liveId);

  useEffect(() => {
    void fetch(`${API}/config`)
      .then((res) => res.json() as Promise<{ codeRequired: boolean }>)
      .then((config) => setCodeRequired(config.codeRequired))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!liveId) return;
    // A closing page has time for one request only.
    const onPageHide = () => void stopSession(API, liveId, 1);
    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, [liveId]);

  async function start(event: FormEvent) {
    event.preventDefault();
    // Safari lets an element play sound later only once it has been played inside a tap.
    void narration.current?.play().catch(() => undefined);
    setPhase({ kind: "starting" });
    try {
      const res = await fetch(`${API}/sessions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      if (!res.ok) throw await responseError(res, "The demo phone could not start.");
      setPhase({ kind: "live", session: (await res.json()) as Session });
    } catch (error) {
      setPhase({ kind: "error", message: error instanceof Error ? error.message : String(error) });
    }
  }

  function end() {
    if (liveId) void stopSession(API, liveId, STOP_ATTEMPTS);
    setPhase({ kind: "ended" });
  }

  return (
    <main className="page">
      <audio ref={narration} />
      <header className="brand">
        <img className="app-icon" src={appIcon} alt="" width={36} height={36} />
        Artlog
      </header>
      <section className="guide">
        <h1>Point at a painting. Learn its story.</h1>
        <p className="lede">
          Artlog names the painting in front of you, tells its story with sources, and reads it aloud. Try it here on a
          cloud iPhone that uses the App Store app&rsquo;s live backend. The tour takes about 4 minutes.
        </p>
        <ExternalLink className="listing" href={APP_STORE_URL} aria-label="Get Artlog on the App Store">
          <img className="app-icon" src={appIcon} alt="" width={60} height={60} />
          <span className="listing-text">
            <span className="listing-name">Artlog: Museum Art Scanner</span>
            <span className="listing-meta">Free on the App Store · iPhone</span>
          </span>
          <span className="get">Get</span>
        </ExternalLink>
        <ol className="steps">
          <li>
            <p>
              <b>Scan a painting.</b> The cloud iPhone has no camera, so a video walks up to the painting you pick.
              Artlog names it the same way it does through a real iPhone&rsquo;s camera.{" "}
              <span className="quiet">
                NVIDIA C-RADIOv3-B runs on the iPhone and matches it against about 400,000 artworks. The scan sends no
                pixels.
              </span>
            </p>
            <PaintingPicker key={liveId} sessionId={liveId} />
          </li>
          <li>
            <p>
              <b>Read its story.</b> Every sentence in About this work links to the page it came from.{" "}
              <span className="quiet">
                Tavily finds sources, Nemotron 3.5 Super VL pulls out quoted facts, and Nemotron 3.5 Lightning writes
                only from those.
              </span>
            </p>
          </li>
          <li>
            <p>
              <b>Listen.</b> Turn your sound on and tap Play audio guide. The audio plays from this page.{" "}
              <span className="quiet">
                Nemotron 3.5 Super VL writes the guide, the backend checks each sentence&rsquo;s evidence word for word,
                and a Speechify voice reads it.
              </span>
            </p>
          </li>
          <li>
            <p>
              <b>Try your own photo.</b> Upload one, then tap Photos on the iPhone. No photo handy? Try{" "}
              <ExternalLink href={MET_OPEN_ACCESS_URL}>The Met&rsquo;s open-access collection</ExternalLink>.
            </p>
            <PhotoUpload key={liveId} sessionId={liveId} />
          </li>
          <li>
            <p>
              <b>See what&rsquo;s on.</b> Open Explore for current exhibitions around New York, each linked to the page
              it came from.{" "}
              <span className="quiet">
                Tavily reads museum pages that only load in a browser. Nemotron 3.5 Super VL lists each show, and Artlog
                keeps one only if its quoted title and dates are on the page.
              </span>
            </p>
          </li>
        </ol>
        <p className="closing">
          <b>Also in the app.</b>{" "}
          <span className="quiet">
            For a painting Artlog doesn&rsquo;t know, Nemotron 3.5 Super VL sorts the wall label&rsquo;s text into
            fields and Tavily checks them on the museum&rsquo;s website. Nemotron 3.5 Lightning screens what people add.
            Every Nemotron model runs on Nebius Token Factory.
          </span>
        </p>
        <footer className="links">
          <ExternalLink href={REPO_URL}>Source on GitHub</ExternalLink>
          <ExternalLink href={`${REPO_URL}#how-it-works`}>Technical write-up</ExternalLink>
          {liveId && (
            <button type="button" className="text" onClick={end}>
              End session
            </button>
          )}
        </footer>
      </section>

      <section className="device" aria-label="Cloud iPhone">
        <div className="phone">
          {phase.kind === "live" ? (
            <RemoteControl
              url={phase.session.endpointWebSocketUrl}
              token={phase.session.streamToken}
              sessionId={viewerId}
              autoReconnect
              onTerminated={() => setPhase({ kind: "ended" })}
            />
          ) : (
            <>
              <img className="phone-frame" src={defaultRemoteControlAssets.ios?.frame} alt="" />
              <form className="launch" onSubmit={start}>
                <p className="status" role="status">
                  {phase.kind === "starting"
                    ? "Starting the cloud iPhone. This takes about 20 seconds."
                    : phase.kind === "ended"
                      ? "Session ended."
                      : phase.kind === "error"
                        ? phase.message
                        : "Try the Artlog demo on a cloud iPhone."}
                </p>
                {codeRequired && (
                  <label className="code">
                    Access code
                    <input value={code} onChange={(event) => setCode(event.target.value)} autoComplete="off" required />
                  </label>
                )}
                <button type="submit" disabled={phase.kind === "starting"}>
                  {phase.kind === "starting" ? "Starting…" : phase.kind === "idle" ? "Start" : "Start again"}
                </button>
                <p className="or">or</p>
                <div className="screen-qr">
                  <QRCodeSVG value={APP_STORE_URL} size={76} marginSize={2} title="Artlog on the App Store" />
                  <p>Scan to get Artlog on your own iPhone.</p>
                </div>
              </form>
            </>
          )}
        </div>
      </section>
    </main>
  );
}
