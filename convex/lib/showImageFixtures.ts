/** A PNG header that image-size reads as `width`×`height`. */
export function png(width: number, height: number): Uint8Array {
  const header = new Uint8Array(33);
  header.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(header.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return header;
}

/** A JPEG that image-size reads as `width`×`height`, behind `segments` segments of 64 KiB of photo metadata. */
export function jpeg(width: number, height: number, segments: number): Uint8Array {
  const metadata = new Uint8Array(65_537);
  metadata.set([0xff, 0xe2, 0xff, 0xff]);
  const size = [0xff, 0xc0, 0, 17, 8, height >> 8, height & 0xff, width >> 8, width & 0xff];
  const file = new Uint8Array(2 + segments * metadata.length + size.length);
  file.set([0xff, 0xd8]);
  for (let index = 0; index < segments; index++) file.set(metadata, 2 + index * metadata.length);
  file.set(size, file.length - size.length);
  return file;
}
