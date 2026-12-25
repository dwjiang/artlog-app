/** An `expo-file-system` for code that only asks whether files are there, which `exists` answers by address. */
export function mockFileSystem(exists: (uri: string) => boolean) {
  return {
    Paths: { document: { uri: "file:///documents" } },
    File: class {
      uri: string;
      constructor(...parts: (string | { uri: string })[]) {
        this.uri = parts.map((part) => (typeof part === "string" ? part : part.uri)).join("/");
      }
      get exists() {
        return exists(this.uri);
      }
    },
  };
}
