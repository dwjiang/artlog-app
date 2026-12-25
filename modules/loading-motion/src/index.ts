import { requireNativeView } from "expo";
import type { ViewProps } from "react-native";

/** Fades its content out and back until it unmounts. Holds still under Reduce Motion. */
export const PulseView = requireNativeView<ViewProps>("LoadingMotion", "PulseView");

/** Turns its content clockwise until it unmounts. Holds still under Reduce Motion. */
export const SpinView = requireNativeView<ViewProps>("LoadingMotion", "SpinView");
