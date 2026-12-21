import * as ExpoUI from "@expo/ui";

export function withholdTextChanges() {
  const NativeInput = ExpoUI.TextInput;
  jest.spyOn(ExpoUI, "TextInput").mockImplementation((props) => <NativeInput {...props} onChangeText={undefined} />);
}
