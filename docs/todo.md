# To do

Agreed gaps that nobody is working on. Remove an entry when it ships or is dropped.

## Pictures on Search's popular tags

Each popular tag on Search can carry a picture (`cover` in `tags.popular`), but today every tile shows only the tag's
name. `catalogImage` in `convex/tags.ts` looks for a catalog row in `mediaAssets`, and nothing outside the tests calls
`displayMedia.registerCatalog`, the one function that adds such rows.

Likely fix: let `catalogImage` read the picture from the save's linked artwork through `projectCatalogArtwork`, as
artist covers do, so it follows the same rights and removal rules. The app expects the `catalogMedia` shape, which also
needs a source link and the picture's width and height. Keep to museum pictures: a personal photo is allowed per viewer,
and the weekly pick can't check that.

## Play finished audio guides while they download

Let listeners hear a finished guide sooner on slow connections. Use the same download for playback and offline
replay. Keep the whole-file fallback when `guideStreaming` is off. The [streaming prototype](https://github.com/dwjiang/artlog-app/pull/628)
includes timing measurements and playback tests.

In the iOS app, repeatedly skip past the downloaded audio while offline. Retry should appear after 15 seconds of
silence even if the playhead inches forward. Check that sleep, calls, and unplugging headphones cannot restart
paused audio. Have the playback changes independently reviewed.
