import { getAllCameraDevices, VisionCamera, type CameraViewProps } from "react-native-vision-camera";

import { appStateLabel } from "@/lib/app-state";
import { addBreadcrumb } from "@/lib/observability";

export type CameraSessionEvent = "none" | "started" | "stopped";

export function recordCameraFailure(
  props: Pick<CameraViewProps, "device" | "isActive">,
  lastSessionEvent: CameraSessionEvent,
): void {
  try {
    const devices = getAllCameraDevices();
    // This cache may still be loading; an empty snapshot is not proof of absent hardware.
    addBreadcrumb("camera.failure_snapshot", {
      requested_position: typeof props.device === "string" ? props.device : "explicit",
      requested_active: props.isActive,
      last_session_event: lastSessionEvent,
      app_state: appStateLabel(),
      permission: VisionCamera.cameraPermissionStatus,
      discovery_source: "cached_non_atomic",
      cached_device_count: devices.length,
      cached_back_count: devices.filter((device) => device.position === "back").length,
      cached_front_count: devices.filter((device) => device.position === "front").length,
    });
  } catch {
    // Diagnostics must never prevent the caller from handling the original camera error.
  }
}
