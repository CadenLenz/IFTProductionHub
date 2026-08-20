#!/bin/bash
set -euo pipefail

script_dir="$(cd "$(dirname "$0")" && pwd -P)"
repo_root="$(cd "$script_dir/.." && pwd -P)"
source_parent="$(dirname "$repo_root")"
if [ "$(basename "$source_parent")" = "releases" ]; then
  install_root="$(dirname "$source_parent")"
  active_release="$install_root/current"
  persistent_env="$install_root/.env"
else
  active_release="$repo_root"
  persistent_env="${HOME:-}/Applications/Manufacturing Work Instructions/.env"
fi
env_file="${MWI_ENV_FILE:-$persistent_env}"
[ -r "$env_file" ] || env_file="$repo_root/.env"

fail() {
  printf 'MWI production startup: %s\n' "$1" >&2
  exit 1
}

[ -r "$env_file" ] || fail "Production environment file is missing or unreadable: $env_file"
[ -f "$active_release/apps/api/dist/scripts/start-production.js" ] || fail "Production API build is missing. Build the application before starting the service."
[ -f "$active_release/apps/web/dist/index.html" ] || fail "Production web build is missing. Build the application before starting the service."

node_path="${MWI_NODE_PATH:-$(command -v node 2>/dev/null || true)}"
npm_path="${MWI_NPM_PATH:-$(command -v npm 2>/dev/null || true)}"
[ -n "$node_path" ] && [ -x "$node_path" ] || fail "Unable to locate an executable Node.js runtime. Reinstall the launchd service after making Node available to the production user."
[ -n "$npm_path" ] && [ -x "$npm_path" ] || fail "Unable to locate an executable npm runtime. Reinstall the launchd service after making npm available to the production user."

export PATH="$(dirname "$node_path"):$(dirname "$npm_path"):/usr/bin:/bin:/usr/sbin:/sbin"
export NODE_ENV=production
export MWI_ENV_FILE="$env_file"
export MWI_ACTIVE_RELEASE_PATH="$active_release"
export MWI_NODE_PATH="$node_path"

cd "$active_release"
exec "$node_path" "$active_release/apps/api/dist/scripts/start-production.js"
