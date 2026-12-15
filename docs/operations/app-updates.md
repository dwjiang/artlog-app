# Required app updates

The startup gate compares the installed iOS build number with the selected
Convex deployment's minimum, the newest row of `minimumIosBuilds`. No row means
no minimum. Use increasing build numbers across releases; this is the native
build, not the marketing version. Numeric dotted builds are also supported.

Before raising the minimum, verify the replacement is downloadable for affected
users. Binaries without the gate cannot display the required-update screen. Describe the required-update behavior in App Review notes.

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

The app checks at launch, on foreground, on reconnect, and once per minute while
active. A launch with a cached answer for the deployment opens with that answer
while the check runs; a launch without one waits for the check before mounting
navigation and sync. An outdated build shows the update screen and unmounts the
app content, so a newly raised minimum can let a launch run briefly first. Each
successful response replaces the cached minimum, including removal of the
requirement. The cache is scoped to the deployment and survives an app upgrade.
Builds after 30 also subscribe to the minimum, so a raise reaches open apps at
once, and their root error page waits for a check and shows the update screen
instead when the build is outdated.

A failed or four-second timed-out check uses the cached minimum. With no known
requirement, the app remains usable offline; a previously blocked build stays
blocked. A new binary meeting the cached minimum can open offline. A missing or
invalid native build is reported and does not lock out the app.

This is an app compatibility gate, not an API authorization boundary. Requests
already in flight and clients without the gate are not rejected by it. Breaking
backend changes still need server-side validation for the affected operations.

Both update prompts use Artlog's App Store listing by default. Set
`EXPO_PUBLIC_APP_STORE_URL` at build time to override the destination, for example
`itms-beta://` for TestFlight. A failed link leaves the update action available
for retry.

## Breaking backend changes

Merging to `main` deploys the backend at once, while installed builds keep calling
the API they shipped with. `npm run release:ios` tags each distributed build's
commit `ios-build-<build>`, and the deploy workflow's `npm run convex:compat`
checks the working tree against every tagged build production still supports:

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

Only the user applies the `breaking-api` label, which lets a failing check
deploy. After labeling a merged pull request, re-run its failed workflow.
