import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import Animated, { cubicBezier } from "react-native-reanimated";
import {
  Camera,
  useCameraDevices,
  type CameraDevice,
  type CameraRef,
  type CameraViewProps,
} from "react-native-vision-camera";

import { Colors, Motion } from "@/constants/theme";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { addBreadcrumb, reportError } from "@/lib/observability";
import { reportIfStalled } from "@/lib/stall-report";

import { recordCameraFailure, type CameraSessionEvent } from "./camera-diagnostics";
import { useCameraLifecycle } from "./use-camera-lifecycle";

// A camera that has neither started nor failed by now leaves only a spinner, which no error reports.
const CAMERA_START_STALL_MS = 8_000;
const SQUARE_SIZE = 76;
const LINE = 1;
const TICK = 6;
const easeOut = cubicBezier(...Motion.easeOut);
// The Camera app's focus box blinks while it focuses, then dims before it goes.
const blink = {
  from: { opacity: 1 },
  "12%": { opacity: 1 },
  "25%": { opacity: 0.5 },
  "38%": { opacity: 1 },
  "50%": { opacity: 0.5 },
  "85%": { opacity: 0.5 },
  to: { opacity: 0 },
};
const settle = {
  ...blink,
  from: { opacity: 1, transform: [{ scale: 1.5 }] },
  "12%": { opacity: 1, transform: [{ scale: 1 }] },
};

// The main lens on recent Pro iPhones cannot focus on subjects as close as a label or a small work. A back device that
// pairs it with an autofocusing ultra-wide hands those subjects to the ultra-wide, as the Camera app's macro mode does;
// it opens zoomed to its first lens switch so the view matches the main lens. Fixed-focus ultra-wides gain nothing, so
// those phones, and phones without one, keep the main lens alone.
function closeFocusBackCamera(devices: CameraDevice[]) {
  for (const type of ["dual-wide", "triple"]) {
    const device = devices.find((candidate) => candidate.position === "back" && candidate.type === type);
    const mainLensZoom = device?.zoomLensSwitchFactors[0];
    const ultraWideFocuses = device?.physicalDevices.some(
      (lens) => lens.type === "ultra-wide-angle" && lens.supportsFocusMetering,
    );
    if (device && mainLensZoom && ultraWideFocuses) return { device, zoom: mainLensZoom };
  }
  return { device: "back" as const, zoom: undefined };
}

/**
 * A full-bleed back camera preview that focuses and meters where it is tapped, as the Camera app does. Overlays above
 * it must let taps through (`box-none`) wherever they draw nothing.
 */
export function TapToFocusCamera(
  props: Omit<CameraViewProps, "ref" | "style" | "onSubjectAreaChanged" | "device" | "zoom">,
) {
  const { device, zoom } = closeFocusBackCamera(useCameraDevices());
  useCameraLifecycle(props.isActive);
  const camera = useRef<CameraRef>(null);
  const currentRequest = useRef<symbol>(undefined);
  const [focus, setFocus] = useState<{ x: number; y: number; tap: number }>();
  const reduced = useReducedMotion();
  const startup = useRef<() => void>(undefined);
  const interruption = useRef<string>(undefined);
  const lastSessionEvent = useRef<CameraSessionEvent>("none");
  const latestOnStopped = useRef(props.onStopped);
  useEffect(() => {
    latestOnStopped.current = props.onStopped;
  });
  // VisionCamera removes its listeners before it stops the session on unmount, so that stop never reaches the owner.
  useEffect(
    () => () => {
      if (lastSessionEvent.current === "started") latestOnStopped.current?.();
    },
    [],
  );
  // A stopped session drops its pending request; the restart returns focus to automatic.
  useEffect(
    () => () => {
      currentRequest.current = undefined;
    },
    [props.isActive],
  );
  useEffect(() => {
    if (!props.isActive) return;
    const settled = new Promise<void>((resolve) => {
      startup.current = resolve;
    });
    void reportIfStalled(settled, "camera.start_stalled", CAMERA_START_STALL_MS, {
      data: () => ({ interruption: interruption.current ?? null }),
    });
    return () => startup.current?.();
  }, [props.isActive]);

  function resetFocus() {
    // Invalidate first: resetting rejects any pending metering request as canceled.
    currentRequest.current = undefined;
    setFocus(undefined);
    camera.current?.resetFocus().catch((error) => reportError(error, "camera.reset_focus"));
  }

  return (
    <Pressable
      testID="camera-preview"
      accessible={false}
      disabled={!props.isActive}
      style={StyleSheet.absoluteFill}
      onPress={({ nativeEvent: { locationX: x, locationY: y } }) => {
        const request = Symbol();
        currentRequest.current = request;
        setFocus((previous) => ({ x, y, tap: (previous?.tap ?? 0) + 1 }));
        camera.current?.focusTo({ x, y }, { autoResetAfter: null }).catch((error: unknown) => {
          if (currentRequest.current !== request) return;
          // VisionCamera's iOS metering errors expose messages, not error codes.
          const message = error instanceof Error ? error.message : "";
          if (message.includes("The metering operation has been canceled!")) return;
          if (!message.includes("The metering operation has timeouted!")) reportError(error, "camera.focus");
          // A timeout leaves iOS in one-shot metering mode instead of continuous autofocus.
          resetFocus();
        });
      }}
    >
      <Camera
        {...props}
        device={device}
        zoom={zoom}
        onStarted={() => {
          lastSessionEvent.current = "started";
          startup.current?.();
          // Every camera screen shares the lens, and VisionCamera never resets its metering on start. A screen that
          // stopped mid-request can leave one-shot focus and exposure, which hold their first result until a tap.
          resetFocus();
          props.onStarted?.();
        }}
        onStopped={() => {
          lastSessionEvent.current = "stopped";
          props.onStopped?.();
        }}
        onError={
          props.onError
            ? (error) => {
                startup.current?.();
                recordCameraFailure({ device, isActive: props.isActive }, lastSessionEvent.current);
                props.onError?.(error);
              }
            : undefined
        }
        onInterruptionStarted={(reason) => {
          interruption.current = reason;
          addBreadcrumb("camera.interrupted", { reason });
          props.onInterruptionStarted?.(reason);
        }}
        onInterruptionEnded={() => {
          interruption.current = undefined;
          addBreadcrumb("camera.interruption_ended");
          props.onInterruptionEnded?.();
        }}
        ref={camera}
        style={StyleSheet.absoluteFill}
        // The tapped point holds until the view moves on, then focus returns to the center.
        onSubjectAreaChanged={() => {
          if (!focus) return;
          resetFocus();
        }}
      />
      {focus && (
        <Animated.View
          key={focus.tap}
          pointerEvents="none"
          style={[
            styles.square,
            { left: focus.x - SQUARE_SIZE / 2, top: focus.y - SQUARE_SIZE / 2 },
            {
              animationName: reduced ? blink : settle,
              animationDuration: 2000,
              animationTimingFunction: easeOut,
              animationFillMode: "forwards",
            },
          ]}
        >
          <View style={[styles.tick, styles.vertical, { top: 0 }]} />
          <View style={[styles.tick, styles.vertical, { bottom: 0 }]} />
          <View style={[styles.tick, styles.horizontal, { left: 0 }]} />
          <View style={[styles.tick, styles.horizontal, { right: 0 }]} />
        </Animated.View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  square: {
    position: "absolute",
    width: SQUARE_SIZE,
    height: SQUARE_SIZE,
    borderWidth: LINE,
    borderColor: Colors.light.cameraFocus,
  },
  tick: { position: "absolute", backgroundColor: Colors.light.cameraFocus },
  vertical: { left: "50%", marginLeft: -LINE / 2, width: LINE, height: TICK },
  horizontal: { top: "50%", marginTop: -LINE / 2, width: TICK, height: LINE },
});
