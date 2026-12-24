const COMMONS_FILE_PATH = "https://commons.wikimedia.org/wiki/Special:FilePath/";

/**
 * Where a phone loads a stored thumbnail from. Commons' Special:FilePath only redirects to Special:Redirect/file, so
 * this skips that hop. Queries must agree on this form: a phone downloads a picture again under each new address.
 */
export function thumbnailLink(stored: string): string {
  if (!stored.startsWith(COMMONS_FILE_PATH) || !/[?&]width=/.test(stored)) return stored;
  return `https://commons.wikimedia.org/wiki/Special:Redirect/file/${stored.slice(COMMONS_FILE_PATH.length)}`;
}

/** Only known whole-image resize variants can supply the ORB reference's aspect ratio. */
export function thumbnailShowsReference(thumbnail: string, reference: string): boolean {
  return imageKey(thumbnail) === imageKey(reference);
}

function imageKey(value: string): string {
  try {
    const url = new URL(value);
    if (url.hostname === "commons.wikimedia.org" && url.pathname.startsWith("/wiki/Special:FilePath/")) {
      url.searchParams.delete("width");
    } else if (url.hostname === "www.artic.edu") {
      url.pathname = url.pathname.replace(/^(\/iiif\/2\/[^/]+\/full\/)\d+,(\/0\/default\.jpg)$/, "$1size$2");
    } else if (url.hostname === "kokoelma.kansallisgalleria.fi") {
      url.pathname = url.pathname.replace(/^(\/media-assets\/[^/]+\/jpg\/)\d+(\/[^/]+)$/, "$1size$2");
    }
    return url.href;
  } catch {
    return value;
  }
}
