# Artlog data pipeline

Local Python jobs for venue seeding, corpus builds, Convex imports, enrichment,
and calibrator training. For existing data, start with the
[corpus inventory](../../docs/operations/corpus.md); deployment state lives in the
[production reference](../../docs/operations/production.md).

## Setup

Requires `uv` and Python 3.12 or newer. From the repository root:

```sh
cd scripts/data
uv sync --locked
export SCRATCH_DIR="$PWD/scratch"   # or an absolute path to an existing corpus
```

Run the commands below from `scripts/data/` unless stated otherwise. Each job
lists its options with `uv run python -m pipeline.<job> --help`. Prefix long
runs with `caffeinate -i` to prevent idle sleep on macOS.

Settings read the process environment, then the root `.env.local`. See
[`.env.example`](../../.env.example) for placeholders; keep credentials out of git.

| Variable                        | Purpose / default                                                                  |
| ------------------------------- | ---------------------------------------------------------------------------------- |
| `CONVEX_URL`                    | Target deployment URL; match the app's `EXPO_PUBLIC_CONVEX_URL`                    |
| `CONVEX_DEPLOY_KEY`             | Admin deploy key for that same deployment                                          |
| `SCRATCH_DIR`                   | Downloads, metadata, features, and checkpoints; defaults to `scripts/data/scratch` |
| `DEVICE`                        | Torch device; defaults to MPS, then CUDA, then CPU, depending on availability      |
| `CRAWLER_CONTACT`, `USER_AGENT` | Optional crawler contact or full User-Agent override                               |
| `LOG_LEVEL`                     | Defaults to `INFO`                                                                 |

Before live jobs, confirm the target and deploy this workspace's backend functions.
Worktrees share the dev deployment and can replace one another's function set.
For the configured **dev** deployment, run from the repository root:

```sh
npx convex dev --once
```

## Venue seed and bundled database

Seed venues before building metadata or importing objects:

```sh
caffeinate -i uv run python -m pipeline.seed_venues --all --out out/
sqlite3 out/venues.db 'PRAGMA integrity_check; SELECT count(*) FROM venues;'
cp out/venues.db ../../assets/venues.db
```

Commit `assets/venues.db` after a successful full run against production. The
export records its deployment and that deployment's latest venue change; every 30
days phones fetch the venues added or edited after it, so re-export only for the
next app build. A build on another deployment discards the bundled rows and
downloads that deployment's full venue table before fetching later changes.

For a smaller seed, replace `--all` with `--countries US,FI`, the least needed
to import the [corpus built below](#build-the-corpus). Country-filtered runs
still export every museum already in the deployment; use them for local checks,
not to replace the bundled full census. Repeat a command to resume; use
`--refresh` once for a fresh census, then omit it when resuming.

To fill `city`, `cityKey` and `country` on the venues already in the deployment
without a census, replace `--all` with `--cities-only`. It resolves each museum's
city from its Wikidata administrative areas, falling back to its location and the
towns its street address names, then exports as above, so it is also the quick way
to re-export after a venue-column change.

## Build the corpus

### 1. Corpus metadata

```sh
uv run python -m pipeline.sources.fetch --met --aic --aic-live --cma --fng
caffeinate -i uv run python -m pipeline.sources.fetch --wikidata
caffeinate -i uv run python -m pipeline.build_metadata --sources met,aic,wikidata,cma,fng
```

Met and Wikidata contribute paintings plus public-domain flat works (drawings, prints,
photographs, manuscript leaves and the like); Cleveland (`cma`) and the Finnish National
Gallery (`fng`) contribute flat works with a CC0 image. Met hydrates each public-domain
row from its API; it throttles bursts past about 80 requests a minute, so keep it near
one request a second.

Source snapshots go under `$SCRATCH_DIR/dumps/`. Normalized metadata goes under
`$SCRATCH_DIR/metadata/`; `stats.json` marks completion. This stage makes no
Convex writes and downloads no image bodies. It reads seeded venue keys from
Convex unless `--venues /path/to/keys.json` supplies a saved JSON array.

Repeat commands to resume. Use a new scratch directory for a fresh snapshot,
and keep one writer per directory. Use `build_metadata --retry-met-denied`
to retry cached denials and unchecked rows.
AIC defaults to a complete live metadata snapshot; its blocked images are omitted.

### 2. Index build

First create `scripts/model/out/fakequant_state.pt` using the
[model export guide](../model/README.md), or pass `--fakequant /path/to/file.pt`.

```sh
caffeinate -i uv run python -m pipeline.build_index --stage download,drift,embed
```

For a pilot, add `--limit 1000`. Use a separate scratch directory and rebuild
metadata before switching from a pilot to a full build. Resume requires the
same image inputs, limit, and shard size, and the same model version and weights
once a shard is embedded.

Every embedding run checks model drift against the iPhone reference, then
processes one image shard at a time and deletes its images after embedding.
Features, metadata, and checkpoints remain. Repeat the command after an
interruption; `build_index --stage cleanup` removes leftover images.

### 3. Dedupe

```sh
caffeinate -i uv run python -m pipeline.build_index --stage dedupe
```

This validates metadata against the feature build and writes
`$SCRATCH_DIR/merged/`, retaining source aliases, embedding views, and one ORB
reference per indexed survivor. Keep this snapshot unchanged during import.
Imports need no penalty files and set corpus penalties to zero.

### Small corpus for development and previews

Imports default to 1,000 surviving objects sampled across sources. Export a
portable package to a new directory and inspect its import plan:

```sh
uv run python -m pipeline.push --in "$SCRATCH_DIR/merged" --export "$SCRATCH_DIR/small-corpus"
uv run python -m pipeline.push --in "$SCRATCH_DIR/small-corpus" --dry-run
```

Both commands are offline and need no credentials. For a different size, pass
the same `--limit N` to export, dry-run, and upload. The package retains aliases, metadata,
placements, and features; `selection.json` lists counts and required museum keys.

Configure credentials for the intended deployment and seed its required museums,
then upload with a deployment-specific checkpoint:

```sh
uv run python -m pipeline.push --in "$SCRATCH_DIR/small-corpus" --checkpoint "$SCRATCH_DIR/push-dev.json"
```

Repeat the same command to resume. Changed inputs, deployment, or Pinecone index
require a separate checkpoint. Imports upsert: existing rows remain, and
different selections accumulate. Reports are written beside the checkpoint.

Unchanged metadata, vector payloads, descriptor references, and zero penalties
are not rewritten. Vector overlap checks read small identity rows. Each import
verifies a deterministic 2% sample per source and stage, including actual vector
and ORB bytes, and audits thumbnails for sampled objects. The import waits for
the Pinecone sync queue, then verifies sampled remote vectors and partitions at
float32 precision. Configure both Pinecone environment variables on Convex first. This is a sample, not
proof that every stored row matches. The report records its fraction, timestamp,
checked counts, and mismatches. A completed checkpoint reuses its successful
verification; use a new checkpoint to verify the same inputs again.

Use `--verify-fraction 1` for an explicit full readback, or another fraction in
`(0, 1]`. A failed readback is not cached. App activity can move the final totals;
when they differ from the plan, the import checks that every imported row is stored.

The Python writer uploads vector and ORB bytes directly to private R2 using signed
URLs. It prepares up to four 100-file batches concurrently with a shared pool of
32 upload workers, reusing HTTP connections between batches. The full importer
continuously refills preparation while committing earlier batches in order,
holding at most four prepared batches plus the committing batch. It checkpoints
every acknowledged batch of up to 100 rows. Convex verifies size, MIME type, MD5,
and signed SHA-256 metadata with up to 32 concurrent HEAD requests per batch
before accepting archive references; bytes are checked again during sampled
readback. Retries reuse existing matching archives, and uncommitted files expire
through the normal lease cleanup. Feature ingestion actions accept archive
references, so callers with raw feature rows use `ConvexWriter.ingest_features`,
`ConvexWriter.upsert`, or `ConvexWriter.ingest_feature_batches` for a lazy stream
of batches. Close a partially consumed stream to wait for pending uploads without
committing later rows. Configure R2 and Pinecone on the deployment.

Preflight checks four read batches concurrently and saves contiguous progress
before writes begin. Resume validates the input fingerprint, deployment, search
index, and unchanged baseline counts. Keep one importer per checkpoint; a changed
baseline during preflight requires review and a new checkpoint. Python callers
can use `with ConvexWriter(settings) as writer` to close its upload connections.

Vector metadata commits queue Pinecone writes. Training vector exports use
actions to read the archives. A database reset requires a new import checkpoint.

Full imports use `push --in "$SCRATCH_DIR/merged" --full` and require every shard
from a full build; pilots and exported subsets are refused. The
[corpus import guide](../../docs/operations/corpus-imports.md) covers full imports
and verification reports.

## Add sources to an imported corpus

Build only the objects an imported package lacks, in a new scratch directory, then
dedupe them against that package so a new record that duplicates an imported one
becomes its alias. Imported rows are never rewritten; the additions' placements and
views attach to the imported survivors.

```sh
export SCRATCH_DIR="/path/to/additions"   # metadata/, images/, features/
caffeinate -i uv run python -m pipeline.build_metadata --sources wikidata,cma,fng \
  --dumps /path/to/dumps --venues venue-keys.json \
  --exclude-objects "$IMPORTED/objects.jsonl" --out "$SCRATCH_DIR/metadata"
cp -R "$IMPORTED_SCRATCH/calibration" "$SCRATCH_DIR/calibration"   # pinned drift images
caffeinate -i uv run python -m pipeline.build_index --stage download,drift,embed
uv run python -m pipeline.dedupe --base "$IMPORTED" --features "$SCRATCH_DIR/features" \
  --metadata "$SCRATCH_DIR/metadata" --out "$SCRATCH_DIR/merged"
uv run python -m pipeline.push --in "$SCRATCH_DIR/merged" --full --dry-run
```

On-view feeds (`gardner`, `louvre`, `ng`, `reina`, `rijks`, `thyssen`, `vgm`, `wallace`) say which
works a museum hangs now and in which room, without images. Fetch them with
`pipeline.sources.fetch --ng --louvre …`, then list them in `--sources` above. Each row names one
imported object, by owner and accession number or, where the museum publishes no numbers, by
Wikidata item; it becomes that object's alias and joins its artwork, so the feed adds no artworks
and its placement attaches to that object. Rows that name none or several are dropped. With no
images to download, the index stage only records the drift check. Feeds that read website pages
honour robots.txt; the Rijksmuseum and Thyssen fetches cache their pages under the dump directory
and resume.

An imported object keeps the owner it was imported with. When the owner map later resolves one it
lacked, such as a museum department, `pipeline.reown` lists those objects from the Wikidata
snapshot; pass its output to `build_metadata` as a last `--exclude-objects` and to `dedupe` as
`--owner-corrections`, which packages them for the import to fill in:

```sh
uv run python -m pipeline.reown --dumps /path/to/dumps/wikidata --venues venue-keys.json \
  --imported "$IMPORTED/objects.jsonl" --owner wikidata:Q19675 --out owner-corrections.jsonl
```

Repeat `--exclude-objects` and `--base` to stack a later batch on earlier ones. The
package's `external-references.jsonl` names the imported rows it points at; the push
checks they exist before writing. `--limit N` samples only the package's own survivors,
so a pilot needs no imported rows. Some calibration images change upstream, so reuse the
cached set whose hashes are pinned rather than refetching it.

## Exhibition checklists

Use the [JSON example](../../shared/sources/fixtures/checklist-example.json) for
permissioned checklists. `owner` identifies the lending museum; the host venue
is separate. Dates are inclusive local dates at the host venue.

```sh
uv run python -m pipeline.ingest_checklist ../../shared/sources/fixtures/checklist-example.json --dry-run
uv run python -m pipeline.ingest_checklist /path/to/checklist.json
```

The dry run validates locally without credentials or writes. CSV is also
supported; see `ingest_checklist --help` for required exhibition arguments.
Imports report unresolved rows for correction and retry. Repeated placements
are reused; a later batch failure leaves earlier batches committed.

## Enrichment

Research searches approved museum domains and the verified owner's sites. If the
accepted non-Wikidata text totals less than 1,200 characters, it reads at most one
additional linked Wikipedia language and, if still thin, makes one fallback
search. Each artwork uses at most two Tavily searches, each subject to the daily
cap. An owner essay without an artwork link must name the matching accession,
title and artist together. Runtime and batch share the domain scores and research
policy under `shared/sources/`.

Research also reads up to five distinct public HTTPS references from the artwork's
Wikidata statements and the Source/References cells of its first linked Commons
file. Tavily advanced Extract reads those pages without a publisher allowlist; links on
those pages are not followed. DeepSeek rejects unrelated or uncertain
objects. Artist/date conflicts save their exact evidence, hold enrichment and
narration, and appear in `review:listResearchConflicts`; `review:replaceFactSheet`
clears the hold after deliberate review. The conflict query returns `{ rows, cursor }`;
pass its cursor back until it is null, even when a page's rows are empty.
Reference-derived facts retain both the source URL and the Wikidata/Commons URL
that cited it. Narration applies the catalogue filter in `shared/audio/guide.ts`.
Each extraction batch reserves two Tavily credits
and reconciles provider usage; reference review adds one model call.

To inspect richer research for an already-enriched artwork, use `--dry-run`.
After reviewing the preview, explicitly invalidate its research with
`docent:invalidateDocent` (`includeResearch: true`) before regenerating it;
source-coverage changes do not automatically erase cached descriptions.

The batch includes contributed and currently on-view artworks with missing or
empty descriptions, even if a previous attempt wrote a fact-sheet timestamp.
Nonempty research is reused; empty research is fetched again. Successful
paragraphs are skipped. A started work that gets no paragraphs is marked the way
the app marks it: failed attempts remain retryable, and research that found
nothing waits 30 days, as it does for scans. Run the bounded batch below after
changing source coverage to fill those gaps.

Set `AI_GATEWAY_API_KEY` and `TAVILY_API_KEY` alongside the Convex credentials in
the root `.env.local` or process environment. Use a standard key from the
[Vercel AI Gateway dashboard](https://vercel.com/d/ai-gateway) on a team eligible
for [zero data retention](https://vercel.com/docs/ai-gateway/security-and-compliance/zdr).
The batch uses DeepSeek V4.1 Flash (`deepseek/deepseek-v4.1-flash-1214`) for
reference review, fact extraction and stories. The `FACT_SHEET_MODEL` and
`DOCENT_MODEL` settings apply only to Convex.

```sh
uv run python -m pipeline.enrich.run --artwork met:436535 --dry-run
uv run python -m pipeline.enrich.run --budget 200 --batch 20
```

**Enrichment dry runs spend provider usage and record it in Convex**, while
leaving artwork content and claims untouched. `--budget` limits attempted
artworks, including failures. Daily provider caps still apply. Review JSON Lines
on stdout and the summary on stderr before another run. The `token_factory_calls`
counter includes DeepSeek calls under the same daily limit as the app.
`estimated_model_usd` estimates list cost from reported tokens, including cached
input. Token Pass coverage and provider pricing can change the amount billed.

## Calibrator training

Requires the full merged corpus package (production is imported from it) and the model
export (`scripts/model/out/fakequant_state.pt` unless `--fakequant` says otherwise).
Sampling reads vectors and ORB references from the package, never from Convex, and
downloads the sampled public-domain images itself.

```sh
uv run python -m pipeline.calibrator.sample \
  --index "$HOME/Documents/Artlog Data/jobs/scratch/merged-pca512" --objects 6000
uv run python -m pipeline.calibrator.train
```

Use the index build's accepted dtype (`--dtype float16` or `--dtype float32`).
Outputs default to `out/`; keep the training manifest, feature rows, model JSON,
metrics, and report together. Training does not install weights. See the
[output contract](../../shared/calibrator/README.md) and
[evaluation findings](../../docs/experiments/README.md#calibration).

Feature manifests with an explicit incompatible `modelVersion` are rejected before training.
Candidate rows record `candidateArtworkId`: two distinct artworks that both meet the confident
threshold and eligibility rules soften the winning answer. Legacy rows without artwork IDs use
object IDs, which conservatively treats multiple objects of one artwork as distinct; regenerate
those rows before using their ambiguous-match counts to choose production thresholds.

## Offline recognition evaluations

The small offline ORB evaluation needs no model weights, network, or credentials:

```sh
uv run python -m pipeline.calibrator.evaluation --out ../../.context/orb-robustness.json
```

It uses the [committed CC0 painting](fixtures/README.md), three fixed seeds, mild/saturated glare, partial crops retaining
75%, 50%, 25%, or 10% of image area, combined crop/glare, and unrelated noise/blank inputs. The
report preserves pixel hashes and per-condition verified/missed/false-verified counts, plus a
15/30/50-inlier threshold sweep. This single-reference synthetic workload measures Python/OpenCV
ORB robustness only: it does not measure embedding retrieval, calibrated confident decisions,
TypeScript RANSAC parity, look-alike artwork rejection, or real camera accuracy.

## Verification

From `scripts/data/`:

```sh
uv run pytest -q
uv run ruff check .
uv run ruff format --check .
```

For changes to Convex ingest or the shared ORB format, also run from the repo root:

```sh
npm run test:convex
npm run test:app -- --runInBand shared/orb/python-fixture.test.ts
```

Implementation and co-located tests live in `pipeline/`. Fixture attribution is
in [fixtures/README.md](fixtures/README.md). Keep generated data in gitignored
`scratch/`, `out/`, and `checkpoints/` directories or outside the repository.
