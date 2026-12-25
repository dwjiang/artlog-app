# Production operations

| Purpose     | Deployment              | Client URL                                   |
| ----------- | ----------------------- | -------------------------------------------- |
| Development | `usable-owl-256`        | `https://usable-owl-256.convex.cloud`        |
| Production  | `admired-goldfinch-660` | `https://admired-goldfinch-660.convex.cloud` |

Both belong to `daniel-jiang/artlog`. Production uses its own Pinecone index
`artlog-prod-512` and a private R2 bucket. Convex file IDs identify R2 objects.
Deployment counts and import progress belong in live queries and checkpoint
reports, not in this reference; see [corpus imports](corpus-imports.md).

## Configuration boundaries

Production requires `APPLE_BUNDLE_ID=app.artlog.ios`,
`APP_ATTEST_APP_ID=J4UW2CVVY4.app.artlog.ios`, `APP_ATTEST_REQUIRED=true`, and
`APP_ATTEST_ALLOW_DEV=false`. Supported model versions must match the bundled
CoreML asset and corpus. Keep `FLAG_RIGHT_NOW=off` because source retrieval does
not establish semantic grounding; see [the evaluation limits](../experiments/README.md#tavily-and-right-now).
Leave `DEMO_BOT_JWKS` and `FLAG_DEMO_ACTIVITY` unset unless demo activity on
production was explicitly requested; see [demo activity](../demo-activity.md).
Set `APP_FEATURES_OFF` only to [switch off an app feature](app-updates.md#switch-off-an-app-feature).

Account deletion revokes Sign in with Apple with a Sign in with Apple key whose
primary App ID is `app.artlog.ios`: set `APPLE_TEAM_ID=J4UW2CVVY4`, `APPLE_KEY_ID`,
and `APPLE_PRIVATE_KEY` (`npx convex env set APPLE_PRIVATE_KEY --from-file AuthKey_<id>.p8`).
Without them, deletion still completes and Sentry reports `apple_unconfigured`
under `accounts.revoke_apple`.

Authentication uses independent `JWT_PRIVATE_KEY` and `JWKS`. Runtime providers
require `AI_GATEWAY_API_KEY`, `TAVILY_API_KEY`, `SPEECHIFY_API_KEY`, and `OPENAI_API_KEY`.
Set `LABEL_MODEL`, `FACT_SHEET_MODEL`, `DOCENT_MODEL`, and `MODERATION_MODEL` to
`deepseek/deepseek-v4.1-flash-1214` on Convex. Token Factory models also need `NEBIUS_API_KEY`.

Use a standard AI Gateway key and keep credits available so DeepSeek requests can
fall back to credits when the team's [Token Pass](https://vercel.com/docs/ai-gateway/token-pass)
runs out. A key restricted to Token Pass returns HTTP 429 at the five-hour limit or HTTP 403
at the monthly limit, even with credits available.

Without the Speechify key, narration reports `narration_not_configured`; without the
OpenAI key, shared-text moderation uses its local fallback. Configure provider call/credit caps for the deployment.

Search requires `PINECONE_API_KEY` and `PINECONE_INDEX_HOST`; private file storage
requires `R2_BUCKET`, `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, and
`R2_SECRET_ACCESS_KEY`. Keep credentials outside source control. The site's
origin is `https://admired-goldfinch-660.convex.site`; `https://artlog.dwjiang.com` proxies
its legal pages, and that domain's `/privacy` and `/support` supply the App Store Connect
Privacy Policy and Support URLs. Provider/model configuration belongs in
[the environment template](../../.env.example) and runtime adapters.

Push notifications use Expo's push service. Apple delivery requires an APNs key
for `app.artlog.ios` in the project's EAS credentials (`eas credentials -p ios`,
Push Notifications). Missing credentials fail receipts and report
`push_invalid_credentials` through Sentry under `push.receipts`. EAS/store
commands require an explicit request.

## Select production explicitly

The normal `.env.local` targets development and can contain a development key.
Keys take precedence over project selection. Create the gitignored
`.context/production-target.env` with only:

```dotenv
CONVEX_DEPLOYMENT=prod:admired-goldfinch-660
```

With Convex account authentication and no deployment key or token exported in
the shell, inspect production from the repository root:

```sh
npx convex run ingest:counts --prod --env-file .context/production-target.env
npx convex run health:ping --prod --env-file .context/production-target.env
```

Python imports use production `CONVEX_URL` and `CONVEX_DEPLOY_KEY` in their own
job process with a target-specific checkpoint. Preserve development `.env.local`.

## Backend deploys

A push to `main` that changes the backend runs
[the deploy workflow](../../.github/workflows/convex-deploy.yml): typecheck and
Convex tests, then `npx convex deploy` with the `CONVEX_DEPLOY_KEY` secret of the
`convex-production` GitHub environment, which admits only `main`, then the deploy
migrations below. [CI](../../.github/workflows/ci.yml) runs lint, the root and
website (`www/`) typechecks, and the app, Convex, Node script and website tests
on pull requests, skipping the app and Convex suites when only documentation
changes, plus
[compatibility with installed builds](app-updates.md#breaking-backend-changes)
when a pull request changes files the deploy workflow watches. That check can make the deploy
raise the minimum iOS build first.

CI does not run the Python tests. After changing one of these folders, run
`uv run pytest -q` in it: `scripts/data/`, `scripts/model/`,
`scripts/model/benchmark/`, `scripts/evals/crop-accuracy/` and
`scripts/evals/token-factory/`. Also run the `scripts/data/` tests after changing
prompts, source rules or fixtures in `convex/lib/` or `shared/`, which they read.

To block merges when CI fails, create an active branch ruleset targeting
`main`, require a pull request, and add `ci` from GitHub Actions as a required
status check. To let [compatibility rechecks](app-updates.md#breaking-backend-changes)
unblock a merge automatically, enable **Allow auto-merge** in the repository
settings and turn on auto-merge for the individual pull request.

A deploy replaces every function, so do
not deploy a branch to production; the next merge would revert it. A deploy does
not run the derived data jobs below. When schema validation rejects production
data, fix the data, then re-run the workflow. A manual deploy of `main` needs
explicit authorization:

```sh
npx convex deploy --env-file .context/production-target.env
```

### Deploy migrations

Production runs only `main`, so a backfill merges before the change that needs
its data. Change a stored shape in two pull requests:

1. Merge a schema and readers that accept both shapes. In the same change,
   make every writer persist the new shape, including for requests from older
   clients. Otherwise a write can restore the old shape after the backfill
   passes a document. Define the backfill with `migrations.define` in
   `convex/migrations.ts` and append it to `deployMigrations`.
2. After the backfill succeeds, merge the schema that accepts only the new
   shape. Its deploy fails schema validation while any document has the old one.

The `migrate` job starts pending migrations in order and polls for about 13
minutes. Convex checks active batches once a minute, even after workflow
polling ends. It starts the next migration once the previous one succeeds.
If a scheduled progress check throws, Convex retries it once after a minute.
A second error or a canceled handoff stops the series. The workflow reports
the migration name, state, and processed count for failures it observes.
Check the Convex logs for error details, which can include document content.
Resume from the last completed batch with **Re-run failed jobs**
on a failed migration job or the next backend deploy. Retrying just the
migration job runs against the live backend. A full re-run rejects a backend
that differs from the current one on `main` before changing production.
`npm run release:ios` stops until every deploy migration has succeeded. Public
functions that installed builds call keep their shapes throughout; see
[app compatibility](app-updates.md#breaking-backend-changes).

## Derived catalog data

A corpus package can title works by their Wikidata item ID, such as `Q100055151`.
After importing one into a deployment, replace those titles, and let the job finish
before rebuilding museum picks, which skip them:

```sh
npx convex run titleBackfill:run --prod --env-file .context/production-target.env
```

Home's museum picks depend on placements. Rebuild them after corpus imports or
when initializing a deployment:

```sh
npx convex run museumPicks:rebuild --prod --env-file .context/production-target.env
```

Search's popular tags refresh on a weekly cron. Initialize or refresh them with:

```sh
npx convex run tags:refreshPopular --prod --env-file .context/production-target.env
```

Search uses artwork search text, artist keys, counts, and covers. `convex import`
skips the trigger that sets search fields. After importing a corpus or initializing
a deployment, populate search fields and refresh artist covers:

```sh
npx convex run artworks:backfillSearchFields '{"cursor":null}' --prod --env-file .context/production-target.env
npx convex run artists:refreshCovers --prod --env-file .context/production-target.env
```

The feed shows a shared photo's original until its feed-sized copy exists. Uploads
queue copies; queue any that are missing, such as for imported photos or failed
copies, with:

```sh
npx convex run feedPhotos:backfill --prod --env-file .context/production-target.env
```

These jobs return before their scheduled pages complete. Inspect completion and
errors rather than treating command return as completion. Export the venue asset
from the actual target before building the iOS app; IDs from another deployment
cannot serve as its catalog references.

## Report review

The terms require report review within 24 hours. Review open reports daily:

```sh
npx convex run review:listReports --prod --env-file .context/production-target.env
npx convex run review:decideReport '{"reportId":"<report ID>","operator":"<reviewer>","decision":"remove","reason":"<reason>"}' --prod --env-file .context/production-target.env
```

`review:getReport` returns the saved reported-content snapshot. `remove` deletes
a comment, hides a wall item or post, or deactivates a profile; `dismiss` retains
it. Inspect the report before choosing the action.

`review:listCorrections` lists the fact corrections waiting for a decision.
`review:decideCorrection` takes a `correctionId` and a `decision`: `accept` holds
the artwork for review, `dismiss` closes the correction without changing it.

Removing an artwork's generated description, transcript or audio also holds the
artwork for review. `review:listFactSheetHolds` lists every held artwork with its
causes (`correction`, `conflicts`, `report`, `takedown`);
`review:replaceFactSheet` lifts all of them.

## Device bans

Device bans are permanent: no function lifts one, and the removal job that
`revert:revertDevice` starts deletes the device's contributions for good. To let
a mistakenly banned device back in, wait for its removal job to finish:

```sh
npx convex run revert:removalProgress '{"deviceId":"<device ID>"}' --prod --env-file .context/production-target.env
```

The job is done when `phase` is `complete`, or when the query returns `null` for
a banned device, because retention deletes a complete job's record 30 days after
`completedAt`. A `stalled` job completes only after `revert:revertDevice` runs
again for the device. Once the job is done, set the device's `banned` to `false`
and remove its `bannedReason` in the dashboard, then delete the device's
`deviceRemovals` row if it remains. A complete job has no `removalDependencies`
left, and while its row exists `revert:revertDevice` starts no new job, so a
later ban would leave the device's newer contributions in place.

## App Review test friend

Seed the test friend described in [social-and-journal.md](../social-and-journal.md)
once per deployment, with a friends-only visit so a new friend has a post to
read and report. Visits take the demo seed's shape (`demoPersonArgs` in
`convex/lib/demoAccounts.ts`); upload their photos with `demoSeed:storeImages`.

```sh
npx convex run reviewFriend:seed '{"username":"testfriend","name":"Test Friend","bio":"A test account. Adds you back right away.","avatar":"<preset ID>","visits":[<visit>]}' --prod --env-file .context/production-target.env
```

Give App Review the username in the review notes.

## iOS distribution

Production builds need the production Convex URL, a venue asset exported from
that deployment, the bundled model asset, Apple signing, and App Store Connect
configuration. Build and submission commands require explicit authorization.
Ship with `npm run release:ios`, which checks these, builds `origin/main`, tags
the commit `ios-build-<build number>`, and submits to TestFlight. Every
distributed build needs that tag. Verify the selected installed build on an iPhone in light mode: sign-in,
production App Attest, scanning, saving, sharing, and deletion. Backend import
readback does not establish device capture or attestation behavior.

Build numbers must increase. A required-update minimum can be raised only after
the replacement is available to affected users; see [app compatibility](app-updates.md).
