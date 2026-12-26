import { Alert } from "react-native";

/** The button named `text` in the last alert. The test must spy on `Alert.alert`. */
export function alertButton(text: string) {
  const button = jest.mocked(Alert.alert).mock.lastCall?.[2]?.find((candidate) => candidate.text === text);
  if (!button) throw new Error(`The last alert has no button named ${text}`);
  return button;
}
