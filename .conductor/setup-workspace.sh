# Type-aware lint resolves the website's imports, so `npm run lint` fails without its packages.
if [ -f www/package-lock.json ]; then
  npm ci --prefix www --prefer-offline --no-audit --no-fund </dev/null
fi

# Archiving a workspace deletes its gitignored .env.local, and restoring it reruns
# setup without Conductor's Files to copy, so setup restores the file itself.
[ "${CONDUCTOR_IS_LOCAL:-0}" = 1 ] || exit 0

root_env="$CONDUCTOR_ROOT_PATH/.env.local"
if [ ! -e .env.local ] && [ -f "$root_env" ]; then
  cp -p "$root_env" .env.local
fi
