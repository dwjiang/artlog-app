# Required app updates

At launch, `appCompatibility:check` checks the iOS build minimum and support
for the app's bundled recognition model before navigation and sync start.
Either requirement blocks the whole app, including the saved collection and
deep links. Deploy this query before distributing a build that calls it.
Older clients still use `appCompatibility:get` for the build minimum.

The newest row of `minimumIosBuilds` sets the minimum. No row means no minimum.
Use increasing native build numbers across releases. Numeric dotted builds
are also supported.

Recognition uses the same `SUPPORTED_MODEL_VERSIONS` list as identification.
An unset variable accepts the server's bundled model. An explicitly empty
list blocks every model. Keep supported releases' model versions in the
comma-separated list when changing the server model.

Before raising the minimum or removing a model, verify that affected users
can download a compatible replacement. Describe the required update in App
Review notes.

The deploy workflow raises the production minimum when a change needs it; see
below. Check the selected deployment before raising it by hand. These commands
target the configured development deployment:

```sh
npx convex run appCompatibility:get '{}'
npx convex run appCompatibility:raiseMinimum '{"build": "42"}'
```

The mutation never lowers the minimum. To lower it, delete the newer rows in the
dashboard. Production changes require explicit authorization and the production
deployment selector. Do not raise the production minimum while the replacement
is still in review or otherwise unavailable.

The app subscribes to changes and checks again on foreground, on reconnect,
and once per minute while active. A new requirement replaces the open app
with the update screen. The root error page uses the same check.

Every launch waits for a fresh answer. A failed check or a four-second timeout
falls back to the last successful answer for this installation and deployment.
A known block still applies offline. A new build can satisfy the cached build
minimum, and a replacement model does not inherit the old model's block.
With no known requirement, the app remains usable offline. A missing or
invalid native build is reported and does not suppress the model check.

This is an app compatibility gate, not an API authorization boundary. Requests
already in flight and clients without the gate are not rejected by it. Breaking
backend changes still need server-side validation for the affected operations.

The update button opens Artlog's App Store listing by default. Set
`EXPO_PUBLIC_APP_STORE_URL` at build time to override the destination, for example
`itms-beta://` for TestFlight. A failed link leaves the update action available
for retry.

## Switch off an app feature

`APP_FEATURES_OFF` on the Convex deployment turns features off for everyone
without an app release. `appCompatibility:check` returns its comma-separated
names, so an open app follows a change within seconds and a closed app at its
next online launch. Something already running, such as a playing guide, is not
stopped.

| Name             | While it is off                                                      |
| ---------------- | -------------------------------------------------------------------- |
| `guideStreaming` | A finished audio guide plays once its whole file has been downloaded |
| `modelLoadAhead` | The recognition model loads with the first scan, not while aiming    |

Switch a feature off on production, and everything back on. Neither command
needs a deploy, and both require explicit authorization:

```sh
npx convex env set APP_FEATURES_OFF guideStreaming --prod --env-file .context/production-target.env
npx convex env remove APP_FEATURES_OFF --prod --env-file .context/production-target.env
```

`env set` replaces the whole list, so name every feature that has to stay off,
as in `guideStreaming,modelLoadAhead`. Apps ignore a name they do not know,
including a misspelled one, and the list still shows it. Compare what they
receive under `off` letter by letter with the table:

```sh
npx convex run appCompatibility:check '{"modelVersion": ""}' --prod --env-file .context/production-target.env
```

A name covers every app version, so switching a repaired feature back on also
turns it on in the faulty version. Give the repaired one a new name, or raise the
minimum build first.

The names live in `src/lib/feature-switch.ts`. A feature is also off while the
app has no list from the server or its last saved answer. A missing or invalid
list never affects the required update.

## Breaking backend changes

Merging to `main` deploys the backend at once, while installed builds keep calling
the API they shipped with. `npm run release:ios` tags each distributed build's
commit `ios-build-<build>`, and `npm run convex:compat`, in pull request CI and
again before each deploy, checks the working tree against every tagged build
production still supports:

- A build at or above the minimum keeps every public function its `src/` calls
  through `api`, plus `auth:signIn` and `auth:signOut`, and every HTTP route it
  shipped with. Each must stay, accept the arguments the build sends, and return
  only values the build expects.
- Builds 30 and older poll for the minimum, and a failed launch query can reach
  their root error page first, so they keep that protection for 30 days after the
  minimum first passes them. After that, `accounts:me`, `devices:me`, and
  `devices:sessionRevoked` stay unchanged, and their other queries may be removed
  but not changed.
- Functions no supported build calls can change freely.

When every build the change breaks is after 30 and older than the App Store
version, the deploy first raises the minimum to the next tagged build, and open
apps show the update screen. Otherwise the check fails: keep the old function
next to the new one, release a build that stops calling it, and remove it once
the minimum passes the builds that call it. The check also fails while the App
Store version has no tag.

The [weekly workflow](../../.github/workflows/compat-recheck.yml) retries CI
while a change waits for an App Store release or for protection to expire. Run
it manually after a release to skip the wait. With
[the required check and auto-merge configured](production.md#backend-deploys),
the change can then merge and deploy.

On a rerun CI checks out the current merge ref so it includes backend changes
on the base branch. It stops if the head has changed since the original run.

After [GitHub's rerun limit](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs)
of 30 days or 50 reruns, the workflow adds or removes `compat-recheck` to
trigger fresh CI on the current head. Set the Actions secret
`COMPAT_RECHECK_TOKEN` to a fine-grained token scoped to this repository with
[Issues write access](https://docs.github.com/en/rest/issues/labels).
GitHub [suppresses label events](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow)
from the built-in token. Without the secret, add or remove the label manually.
An error on one change is reported after the workflow checks the others.

Only the user applies the `breaking-api` label, which lets a failing check
deploy. After labeling a merged pull request, re-run its failed workflow.
