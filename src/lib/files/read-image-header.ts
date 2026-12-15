import { File, FileMode, type FileHandle } from "expo-file-system";

import { imageHeaderSize, type PixelSize } from "./image-header";

/** The upright size of a JPEG or PNG on this phone, read from its header; undefined when the file or header can't be read. */
export function readImageHeaderSize(uri: string): PixelSize | undefined {
  let handle: FileHandle | undefined;
  try {
    const file = new File(uri).open(FileMode.ReadOnly);
    handle = file;
    return imageHeaderSize((offset, length) => {
      file.offset = offset;
      return file.readBytesSync(length);
    });
  } catch {
    return undefined;
  } finally {
    handle?.close();
  }
}
