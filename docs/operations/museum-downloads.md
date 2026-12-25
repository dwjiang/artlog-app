# Museum downloads

The app does not download museum packages. The backend still answers
`museumDownloads.catalog` and `museumDownloads.get`, which
[installed builds](app-updates.md) contain.

Museum packages target the bundled model.
Each package contains established, eligible museum-owned objects with reference
embeddings, ORB features, and cached artwork metadata and reading.

To publish or refresh a museum, first confirm the intended Convex deployment, then
run `npx convex run museumDownloads:build '{"venueId":"<museum document ID>"}'`.
This internal function schedules bounded batches and atomically publishes the
finished package. Running it again restarts an interrupted build.

The catalog excludes packages for other model versions and opted-out
museums. New packages omit withdrawn objects, user-supplied reference vectors, and
objects whose stored ORB reference cannot be read; the build logs each skip and
publishes the rest.
