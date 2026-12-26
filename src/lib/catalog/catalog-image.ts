// Search rows use the catalog's 330-pixel Commons thumbnails; larger pictures ask for more. Commons' file links accept
// any of its standard widths; other hosts serve one size.
export const atCommonsWidth = (url: string, width: number) =>
  url.startsWith("https://commons.wikimedia.org/") ? url.replace(/([?&]width=)\d+/, `$1${width}`) : url;

/** The catalog picture at a size that stays sharp across the screen's width. */
export const pageSizedImage = (url: string) => atCommonsWidth(url, 1280);
