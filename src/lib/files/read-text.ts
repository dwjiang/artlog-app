import type { File } from "expo-file-system";

const utf8 = new TextDecoder("utf-8", { fatal: true });

// For large files, instead of Expo's `text()` and `textSync()`: those hand a string to JavaScript one character at a
// time, which takes several times longer.
export const readText = async (file: File) => utf8.decode(await file.bytes());
export const readTextSync = (file: File) => utf8.decode(file.bytesSync());
