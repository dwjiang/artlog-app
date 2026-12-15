---
name: testflight
description: Build the iOS app locally and ship it to internal TestFlight testers on the production Convex deployment. Run only when the user invokes /testflight.
disable-model-invocation: true
---

# Internal TestFlight release

Invoking this skill is the explicit EAS build and submission request the project guide requires. It ships
to the internal testing group only; a public link or App Store release follows
`docs/operations/production.md`.

Run `npm run release:ios` from a clean checkout of `origin/main`, in the background: it takes about
20–30 minutes. The script checks the source, the EAS production environment, the model assets, that
production runs the commit's backend, and the bundled venue table; then it builds locally, tags the
commit `ios-build-<build number>`, and submits. Do not run its steps by hand or skip a failed check:
installed builds are protected by their tags.

When it stops, report its reason and stop. A venue mismatch needs the table re-exported from
production with the read-only `export_asset` helper in `scripts/data/pipeline/seed_venues.py`,
committed and merged; a backend that is not yet deployed needs the deploy workflow to finish.
`npm run release:ios -- --check-only` runs the checks without building.

Report the script's summary: commit, version, build number, size, tag, and submission URL.
