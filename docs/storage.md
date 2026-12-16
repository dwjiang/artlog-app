# R2 file storage

File bytes live in a private Cloudflare R2 Standard bucket. Convex's `files` table
holds metadata, upload ownership, and cleanup state. Each R2 object's key is its
`files` document ID (`_id`), returned when the upload is reserved. The app's
`storageId` and archive references use that same ID, so lookups read the document
directly without a separate key field or index. These are `files` table IDs, not
Convex `_storage` IDs; file bytes never enter Convex storage.

Embedding archives are private binary objects containing 512 little-endian float64
values. Vector metadata stores their SHA-256 and file key. Offline package builds,
training exports, and Pinecone rebuilds validate the bytes before using them.
Scan evidence and saved-artwork recognition use the same archive format; no database
table retains embedding arrays. Unsupported scan models retain no embedding payload.
Duplicate and grouping comparisons read R2 in actions, then commits recheck the
scan generation, contribution revisions, and selected supporting evidence.

Scan and rejection references expire after 180 days; contribution references last
until removal. Saved-artwork recognition references follow the saved artwork through
merges and deletion. These references can share an archive with a published vector.
Removing the final reference schedules archive expiry after a 31-minute grace
period, allowing in-flight readers to finish. Reattaching the archive cancels expiry.

## Configuration

Create a separate private bucket for each deployment. Keep public access and
`r2.dev` disabled on it. Create S3 credentials with **Object Read & Write** permission
scoped to that bucket. Set these four variables on the corresponding Convex
deployment, using the placeholders in `.env.example`:

- `R2_BUCKET`
- `R2_ENDPOINT` — `https://<account-id>.r2.cloudflarestorage.com`
- `R2_ACCESS_KEY_ID`
- `R2_SECRET_ACCESS_KEY`

These are backend secrets, never `EXPO_PUBLIC_` variables. If supplied through
`.env.local`, synchronize them with the Conductor root checkout and set them on
the dev deployment before deploying. Native iOS uploads do not require browser CORS.

## Delivery and cleanup

Private collection photos and shared media retain their authenticated HTTP
routes. Shared-media requests recheck publication permissions after reading R2.
Their bytes still pass through Convex to preserve revocation behavior, except wall
photos that have a [public copy](#public-wall-photo-copies). A shared
visit photo can also be served at feed size (`size=feed`) from a smaller copy
that is authorized like the original and deleted with it.

Narration, profile photos, contribution thumbnails, and museum packages use
stable `/file?id=...` URLs. That endpoint returns an uncached redirect to a fresh,
one-hour R2 signed URL; the payload travels directly from R2. Only files explicitly
marked for public download can use it. Cached Convex query results therefore do
not contain expiring R2 URLs. Profile photos also require a live profile and account;
contribution crops require current consent, an active device, and eligible rights.
Narration URLs identify the artwork and render; package URLs identify the venue and
version. Every request checks that the file still belongs to that current, visible
source. Bare audio and package file URLs are refused; callers must refresh their
query to obtain a source-bound URL. Previously issued direct-download URLs can continue
working until expiry or physical deletion, as with other bearer links.

Contribution crops upload directly using a fifteen-minute signed PUT URL bound
to the file size, JPEG content type, and `If-None-Match: *`. The immutable object
cannot be overwritten through a reused upload URL. The contribution action checks
ownership and validates the uploaded bytes before committing the reference.

Uploads receive a 24-hour lease. Attaching a ready file clears the lease in the
same mutation that records its reference. Hourly cleanup removes abandoned
reservations and files never attached. Deletion immediately hides the registry
entry and queues an idempotent R2 deletion. Failures report through Sentry and
retry with backoff; the hourly sweep recovers interrupted deletion actions. Direct
uploads defer physical deletion until their upload URL has expired.

## Public wall photo copies

Anyone can already load a public wall's photos by URL, so a deployment can also serve
them from a second, public R2 bucket behind a Cloudflare custom domain. The bucket
holds only the files a public wall item shows (its album photo and, when it was cut
from that photo, the save's crop), each copied under a random key that is never reused.
Database triggers schedule `publicWallCopies:sync` whenever an item, its save, its
photo or its owner's profile changes. The sync deletes the copies the item no longer
publishes, purges their URLs from the CDN cache and uploads missing copies, retrying
failures with backoff. Wall queries return a copy's URL only while the item
still publishes that file; until then the photo loads through `/display-media`.
Copies are immutable, so the app keeps them in its disk cache. A phone that loaded a
copy before its removal keeps it until that cache evicts it or the viewer signs out.

Copies need all four of these Convex variables. Without any one of them, wall photos
load only through Convex:

- `PUBLIC_MEDIA_BUCKET` — the public bucket's name
- `PUBLIC_MEDIA_URL` — its custom domain, for example `https://media.example.com`
- `CLOUDFLARE_ZONE_ID` — the zone holding that domain
- `CLOUDFLARE_CACHE_PURGE_TOKEN` — an API token with Zone → Cache Purge on that zone

The `R2_ACCESS_KEY_ID` credentials also need Object Read & Write on the public bucket.
Serve it from a custom domain, not `r2.dev`, which is rate-limited and skips the CDN
cache. Once a deployment is configured, run `npx convex run publicWallCopies:backfill`
to copy the photos already on walls; it is safe to rerun.

## File identity

Only `files` table IDs are valid file references. UUID object keys and Convex
`_storage` IDs cannot stand in for them. Every producer and reader must use the
same registry identity; changing a key's field name does not convert its bytes
or references.

After storage configuration changes, verify uploads, authenticated photos,
public redirects, narration, museum packages, and file deletion.
