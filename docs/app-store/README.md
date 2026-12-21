# App Store header and search images

The images people see at the top of Artlog's App Store page and in App Store search results on
iOS 27 and later. App screenshots are separate and live in App Store Connect.

| Image                | Source                                       | Output               | Keep important art inside      |
| -------------------- | -------------------------------------------- | -------------------- | ------------------------------ |
| `header.png`         | [`header.html`](header.html)                 | 3840×1646 PNG        | 1646×661, starting at 1097,493 |
| `search-results.jpg` | [`search-results.html`](search-results.html) | 3840×2560 PNG or JPG | 2168×1030, starting at 836,765 |

Neither file may have transparency. iPhones crop the sides of the header, so keep every character
between about 685 and 3155 pixels from the left. That range is an estimate
measured from Apple's sample image.

## Render

Both pages reuse the app's stickers, frames, and font. Run this from the repository root on a Mac
with Google Chrome:

```sh
render() {
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless --disable-gpu --hide-scrollbars \
    --user-data-dir="$(mktemp -d)" --force-device-scale-factor=2 --window-size="$2" \
    --screenshot="$PWD/$3" "file://$PWD/docs/app-store/$1.html"
}
render header 1920,823 docs/app-store/header.png
render search-results 1920,1280 .context/search-results.png
node -e 'require("sharp")(".context/search-results.png").jpeg({ quality: 95, chromaSubsampling: "4:4:4", mozjpeg: true }).toFile("docs/app-store/search-results.jpg")'
```

Keep the scale factor at 2. At 1, thin gaps show between the frame pieces.

## Publish

App Store Connect locks both images while a version waits for review, so place them before
submitting. With the [`asc` CLI](https://asccli.sh):

1. Upload each file with `asc asset-library images upload --library-id <app-id> --file <path>` and
   keep the returned image ID.
2. Place each image on the version's localization by sending the body below to
   `asc api POST /v1/appAssetLibraryPlacements --confirm --body-file <path>`. Use
   `PRODUCT_PAGE_HEADER_ASSET` for the header and `APP_STORE_SEARCH_RESULTS_ASSET` for search. Each
   type holds one image, so first remove any existing placement with
   `asc api DELETE /v1/appAssetLibraryPlacements/<placement-id> --confirm`.
3. Submit the version. Placed images are reviewed and released with it.

```json
{
  "data": {
    "type": "appAssetLibraryPlacements",
    "attributes": { "placementType": "PRODUCT_PAGE_HEADER_ASSET", "placementGroup": "DEFAULT_PROFILE" },
    "relationships": {
      "appStoreVersionLocalization": {
        "data": { "type": "appStoreVersionLocalizations", "id": "<localization-id>" }
      },
      "image": { "data": { "type": "appAssetLibraryImages", "id": "<image-id>" } }
    }
  }
}
```

## Paintings

Reproductions in `paintings/`, resized to 1000 pixels wide. Wikimedia Commons lists each one as
public domain.

| File                      | Work and source                                                                                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `bedroom-in-arles.jpg`    | Vincent van Gogh, [_The Bedroom_](https://commons.wikimedia.org/wiki/File:Vincent_van_Gogh_-_De_slaapkamer_-_Google_Art_Project.jpg)                   |
| `cafe-terrace.jpg`        | Vincent van Gogh, [_Café Terrace at Night_](<https://commons.wikimedia.org/wiki/File:Van_Gogh_-_Terrace_of_a_Café_at_Night_(Place_du_Forum)_1888.jpg>) |
| `grande-jatte.jpg`        | Georges Seurat, [_A Sunday on La Grande Jatte_](https://commons.wikimedia.org/wiki/File:A_Sunday_on_La_Grande_Jatte,_Georges_Seurat,_1884.jpg)         |
| `great-wave.jpg`          | Katsushika Hokusai, [_The Great Wave off Kanagawa_](https://commons.wikimedia.org/wiki/File:Tsunami_by_hokusai_19th_century.jpg)                       |
| `lady-with-an-ermine.jpg` | Leonardo da Vinci, [_Lady with an Ermine_](<https://commons.wikimedia.org/wiki/File:Lady_with_an_Ermine_-_Leonardo_da_Vinci_(adjusted_levels).jpg>)    |
| `mona-lisa.jpg`           | Leonardo da Vinci, [_Mona Lisa_](https://commons.wikimedia.org/wiki/File:Mona_Lisa,_by_Leonardo_da_Vinci,_from_C2RMF_retouched.jpg)                    |
| `starry-night.jpg`        | Vincent van Gogh, [_The Starry Night_](https://commons.wikimedia.org/wiki/File:VanGogh-starry_night_ballance1.jpg)                                     |
| `the-kiss.jpg`            | Gustav Klimt, [_The Kiss_](https://commons.wikimedia.org/wiki/File:The_Kiss_-_Gustav_Klimt_-_Google_Cultural_Institute.jpg)                            |
| `whistlers-mother.jpg`    | James McNeill Whistler, [_Whistler's Mother_](https://commons.wikimedia.org/wiki/File:Whistlers_Mother_high_res.jpg)                                   |
