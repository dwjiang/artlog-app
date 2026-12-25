import { Image } from "expo-image";

const MB = 1024 * 1024;

export function limitImageCache() {
  Image.configureCache({
    // Bound downloaded images; local photos use memory-only caching at their display sites.
    maxDiskSize: 100 * MB,
    // Without a limit, decoded pictures pile up until the app leaves the screen: a kept photo takes 20 MB. This holds four
    // of them, or a full wall of 100 crops at 0.8 MB each, which are not on disk and would download again.
    maxMemoryCost: 96 * MB,
  });
}

// The disk holds the signed-in account's shared visit photos, so leaving an account must clear it too.
export async function clearImageCaches() {
  await Image.clearDiskCache();
  await Image.clearMemoryCache();
}
