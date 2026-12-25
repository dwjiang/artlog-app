# Shared domains

Code and data consumed across the iOS app (`src/`), Convex backend (`convex/`),
and Python tooling (`scripts/data/`, `scripts/model/`). Each domain owns its fixtures.

Shared TypeScript never imports from `src/`. Code reused only
within one runtime stays with that runtime.
