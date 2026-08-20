#!/bin/bash
set -euo pipefail

label="com.inspiredflight.mwi"
plist_path="/Library/LaunchDaemons/$label.plist"

fail() {
  printf 'MWI launchd restart: %s\n' "$1" >&2
  exit 1
}

[ "$(uname -s)" = "Darwin" ] || fail "This command supports macOS only."
[ "$(id -u)" -eq 0 ] || fail "Run this command with sudo."
[ -f "$plist_path" ] || fail "The MWI LaunchDaemon is not installed."

node_path="$(/usr/bin/plutil -extract EnvironmentVariables.MWI_NODE_PATH raw -o - "$plist_path")"
env_file="$(/usr/bin/plutil -extract EnvironmentVariables.MWI_ENV_FILE raw -o - "$plist_path")"
active_release="$(/usr/bin/plutil -extract EnvironmentVariables.MWI_ACTIVE_RELEASE_PATH raw -o - "$plist_path")"
production_user="$(/usr/bin/plutil -extract UserName raw -o - "$plist_path")"
stdout_log="$(/usr/bin/plutil -extract StandardOutPath raw -o - "$plist_path")"
stderr_log="$(/usr/bin/plutil -extract StandardErrorPath raw -o - "$plist_path")"
npm_path="$(dirname "$node_path")/npm"
runtime_path="$(dirname "$node_path"):/usr/bin:/bin:/usr/sbin:/sbin"
[ -x "$node_path" ] && [ -x "$npm_path" ] || fail "Installed Node/npm runtime is missing. Reinstall the service."
[ -r "$env_file" ] || fail "Persistent production environment is missing: $env_file"
[ -L "$active_release" ] || fail "Active current release link is missing: $active_release"
resolved_release="$(cd "$active_release" 2>/dev/null && pwd -P || true)"
install_root="$(dirname "$active_release")"
case "$resolved_release/" in "$install_root/releases/"*) ;; *) fail "Active current link is broken or does not point to a versioned release.";; esac
[ -f "$active_release/apps/api/dist/scripts/start-production.js" ] || fail "Production build is missing."
[ -f "$active_release/apps/web/dist/index.html" ] || fail "Production frontend build is missing."

/usr/bin/sudo -u "$production_user" -H /usr/bin/env NODE_ENV=production MWI_ENV_FILE="$env_file" MWI_ACTIVE_RELEASE_PATH="$active_release" MWI_NODE_PATH="$node_path" PATH="$runtime_path" "$npm_path" --prefix "$active_release" run check:production
/bin/launchctl enable "system/$label"
/bin/launchctl kickstart -k "system/$label"

port="$(cd "$active_release" && /usr/bin/sudo -u "$production_user" -H /usr/bin/env NODE_ENV=production MWI_ENV_FILE="$env_file" MWI_ACTIVE_RELEASE_PATH="$active_release" MWI_NODE_PATH="$node_path" PATH="$runtime_path" "$node_path" --input-type=module -e 'const { env } = await import("./apps/api/dist/src/config/env.js"); process.stdout.write(String(env.PORT));')"
health_url="http://127.0.0.1:$port/api/health"
healthy=false
attempt=1
while [ "$attempt" -le 30 ]; do
  if /usr/bin/curl --fail --silent --show-error "$health_url" >/dev/null 2>&1; then healthy=true; break; fi
  [ "$attempt" -eq 30 ] || /bin/sleep 1
  attempt=$((attempt + 1))
done
if [ "$healthy" != true ]; then
  /bin/launchctl print "system/$label" >&2 || true
  /bin/launchctl print-disabled system >&2 || true
  /usr/bin/tail -n 80 "$stdout_log" >&2 2>/dev/null || true
  /usr/bin/tail -n 80 "$stderr_log" >&2 2>/dev/null || true
  exit 1
fi
printf 'MWI is healthy at %s\n' "$health_url"
