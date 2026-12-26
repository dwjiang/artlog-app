import { View } from "react-native";

// Passes every prop through to a plain view, so tests find an image by its role and read what it was given.
export function Image(props: object) {
  return <View accessibilityRole="image" {...props} />;
}
