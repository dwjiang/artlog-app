# Conductor workspace scripts

Conductor runs the setup and archive commands saved in its repository settings,
not `settings.toml`; keep the two identical. Both commands read their script from
the local `origin/<default branch>` Git ref, so changes take effect once merged
into `main`, even in workspaces whose checkout predates them.

## Setup

Archiving deletes a workspace's gitignored `.env.local`, and restoring it reruns
setup but not Conductor's Files to copy. `setup-workspace.sh` copies the
repository root's `.env.local` into local workspaces that lack one before
`npm ci` runs. It also installs the packages in `www/`, which `npm run lint`
needs.

## Archive cleanup

Archiving a local workspace stops its Expo, Metro, and Convex development
processes, including detached descendants, based on their working directory.
Unresponsive processes receive SIGKILL after three seconds. Other workspaces
and agent tooling stay running; cleanup does not rely on allocated ports.

Dedicated iOS simulators named `Artlog <workspace> [purpose]` are shut down,
deleted with their app data, and their windows closed. The workspace folder and
display name both match, ignoring case,
spaces, hyphens, underscores, and optional number prefixes such as `03.07`.
Longer workspace names take precedence. A `v<number>` immediately after the name
denotes a different workspace, so `Artlog ndjamena V2 Layout` stays open when
archiving `ndjamena`.

Only use that naming convention for simulators dedicated to that workspace.
Shared devices such as `iPhone 17 Pro` stay; the existing **iOS** Run action
does not create or claim a dedicated simulator. Rename a dedicated device with
`xcrun simctl rename <UDID> "Artlog <workspace>"` to include it in cleanup, or
give a device other workspaces reuse a name that matches no workspace to keep it.

Artlog Xcode builds in DerivedData whose project lies in this workspace or in no
remaining worktree are deleted, except the three most recently built, which
JS-only checks can install instead of rebuilding natively.

Closing lingering Device Hub windows uses the Accessibility API and requires
macOS Accessibility permission; failures are reported without skipping server
shutdown.

Run `npm run test:conductor` to check setup, isolation, and archive failure
handling.
