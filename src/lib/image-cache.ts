import { Image } from "expo-image";

const MB = 1024 * 1024;

export function limitImageCache() {
  Image.configureCache({
    // Bound downloaded images; local photos use memory-only caching at their display sites.
    maxDiskSize: 100 * MB,
    // Without a limit, decoded pictures pile up until the app leaves the screen. This holds five kept photos at 19 MB, or
    // about 100 crops at 1 MB or less. Other people's wall pictures are kept only here, so past it they download again.
    maxMemoryCost: 96 * MB,
  });
}

// The disk holds the signed-in account's shared visit photos, so leaving an account must clear it too.
export async function clearImageCaches() {
  await Image.clearDiskCache();
  await Image.clearMemoryCache();
}
