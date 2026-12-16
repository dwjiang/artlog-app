#!/usr/bin/env bash
set -euo pipefail

# Use the same path filters for pull request CI and for rejecting stale production deploys.
paths=$(yq -e '.on.push.paths[]' .github/workflows/convex-deploy.yml)
specs=()
while IFS= read -r path; do
  specs+=(":(glob)$path")
done <<< "$paths"
git diff --name-only --no-renames HEAD "$1" -- "${specs[@]}"
