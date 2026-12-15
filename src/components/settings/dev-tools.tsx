import { Switch, Text } from "@expo/ui";
import { font } from "@expo/ui/swift-ui/modifiers";
import { useMutation } from "convex/react";
import { useEffect, useRef, useState } from "react";

import { ActionRow, GroupedSection, ValueRow } from "@/components/grouped-list";
import { Gallery } from "@/constants/theme";
import { getAppAttest } from "@/lib/app-attest";
import { signPayload } from "@/lib/attested-write";
import { embedder } from "@/lib/embed/embedder";
import { runCalibrationExport } from "@/lib/embed/run-calibration-export";
import { reportError } from "@/lib/observability";
import { runOrbParityCheck } from "@/lib/orb/run-parity-check";
import { useDevTimings } from "@/lib/settings/use-dev-timings";

import { api } from "../../../convex/_generated/api";

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function Status({ children }: { children: string }) {
  return (
    <Text textStyle={{ color: Gallery.muted }} modifiers={[font({ textStyle: "footnote" })]}>
      {children}
    </Text>
  );
}

type Diagnostic = { status: "idle" } | { status: "running"; progress?: string } | { status: "done"; text: string };

function useDiagnostic(operation: string) {
  const [state, setState] = useState<Diagnostic>({ status: "idle" });
  const inFlight = useRef(false);
  const run = (task: (onProgress: (progress: string) => void) => Promise<string>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setState({ status: "running" });
    void task((progress) => setState({ status: "running", progress }))
      .catch((error: unknown) => {
        reportError(error, operation);
        return message(error);
      })
      .then((text) => {
        inFlight.current = false;
        setState({ status: "done", text });
      });
  };
  return { state, run };
}

function DiagnosticStatus({ state }: { state: Diagnostic }) {
  if (state.status === "done") return <Status>{state.text}</Status>;
  return state.status === "running" && state.progress ? <Status>{state.progress}</Status> : null;
}

export function DevTools({ attested }: { attested: boolean }) {
  const timings = useDevTimings();
  const [timingsError, setTimingsError] = useState<string>();
  const assertSmoke = useMutation(api.devices.assertSmoke);
  const attestation = useDiagnostic("diagnostics.attestation");
  const supported = getAppAttest() !== null;
  const [modelStatus, setModelStatus] = useState<string>();
  const calibration = useDiagnostic("diagnostics.calibration");
  const orbParity = useDiagnostic("diagnostics.orb-parity");

  useEffect(() => {
    let active = true;
    embedder.warmUp().then(
      (warm) => {
        if (active) {
          setModelStatus(
            `Embedding model: ready · load ${Math.round(warm.loadMs)} ms · predict ${Math.round(warm.predictMs)} ms`,
          );
        }
      },
      (error: unknown) => {
        reportError(error, "diagnostics.model.warm-up");
        if (active) setModelStatus(`Embedding model: ${message(error)}`);
      },
    );
    return () => {
      active = false;
    };
  }, []);

  const checkAssertion = () =>
    attestation.run(async () => {
      const signed = await signPayload({ action: "assertSmoke" });
      if (!signed) return "App Attest is unsupported on this device.";
      const first = await assertSmoke(signed);
      const replay = await assertSmoke(signed);
      return `Assertion: ${first.ok ? "accepted" : "rejected"} · Replay: ${replay.ok ? "accepted" : "rejected"}`;
    });

  const exportCalibration = () =>
    calibration.run(async (onProgress) => {
      const { report } = await runCalibrationExport((done, total) => onProgress(`${done}/${total} embeddings`));
      return `Calibration: ${report.count} embeddings · median ${report.embedMedianMs.toFixed(1)} ms · ${report.device}`;
    });

  const checkOrbParity = () =>
    orbParity.run(async () => {
      const report = await runOrbParityCheck();
      return (
        `ORB: ${report.count}/${report.expectedCount} keypoints · ${report.rowsAnywhere} rows match (${report.rowsInOrder} in order)`
        + ` · extract ${report.extractMs.toFixed(1)} ms · blur ${Math.round(report.blurVariance)} · glare ${(report.glareFraction * 100).toFixed(1)}%`
        + ` · triage ${report.triageMs.toFixed(1)} ms · ${report.device}`
      );
    });

  const timingsStatus = timings.failed ? "Couldn't load the timings setting." : timingsError;
  return (
    <>
      <GroupedSection title="Capture">
        {timings.enabled === undefined && !timings.failed ? (
          <ValueRow label="Show capture timings" loading />
        ) : (
          <Switch
            label="Show capture timings"
            value={timings.enabled === true}
            disabled={timings.enabled === undefined}
            onValueChange={(value) => {
              setTimingsError(undefined);
              void timings.change(value).catch((cause) => {
                reportError(cause, "settings.capture-timings.save");
                setTimingsError("Couldn't save the timings setting. Try again.");
              });
            }}
          />
        )}
        {timingsStatus ? <Status>{timingsStatus}</Status> : null}
      </GroupedSection>
      <GroupedSection title="App Attest">
        <Status>{supported ? "App Attest: supported" : "App Attest: unsupported on this device"}</Status>
        <ActionRow
          label="Check App Attest"
          busy={attestation.state.status === "running"}
          disabled={!supported || !attested || attestation.state.status === "running"}
          onPress={checkAssertion}
        />
        <DiagnosticStatus state={attestation.state} />
      </GroupedSection>
      <GroupedSection title="Embedding">
        {modelStatus ? <Status>{modelStatus}</Status> : <ValueRow label="Embedding model" loading />}
        <ActionRow
          label="Export calibration embeddings"
          busy={calibration.state.status === "running"}
          disabled={calibration.state.status === "running"}
          onPress={exportCalibration}
        />
        <DiagnosticStatus state={calibration.state} />
        <ActionRow
          label="Check ORB parity"
          busy={orbParity.state.status === "running"}
          disabled={orbParity.state.status === "running"}
          onPress={checkOrbParity}
        />
        <DiagnosticStatus state={orbParity.state} />
      </GroupedSection>
    </>
  );
}
