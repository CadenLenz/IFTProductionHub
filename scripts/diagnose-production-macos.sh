#!/bin/bash
set -u

label="com.inspiredflight.mwi"
plist_path="/Library/LaunchDaemons/$label.plist"
cloudflare_label="com.cloudflare.cloudflared"

fail() {
  printf 'MWI production diagnostic: %s\n' "$1" >&2
  exit 1
}

plist_value() {
  /usr/bin/plutil -extract "$1" raw -o - "$plist_path" 2>/dev/null || true
}

config_value() {
  local json="$1"
  local key="$2"
  printf '%s' "$json" | "$node_path" -e '
    let input = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => input += chunk);
    process.stdin.on("end", () => {
      const value = JSON.parse(input)[process.argv[1]];
      if (value !== null && value !== undefined) process.stdout.write(String(value));
    });
  ' "$key" 2>/dev/null || true
}

[ "$(uname -s)" = "Darwin" ] || fail "This command supports macOS only."
[ -r "$plist_path" ] || fail "LaunchDaemon plist is missing or unreadable: $plist_path"

node_path="$(plist_value EnvironmentVariables.MWI_NODE_PATH)"
env_file="$(plist_value EnvironmentVariables.MWI_ENV_FILE)"
active_release="$(plist_value EnvironmentVariables.MWI_ACTIVE_RELEASE_PATH)"
working_directory="$(plist_value WorkingDirectory)"
stdout_log="$(plist_value StandardOutPath)"
stderr_log="$(plist_value StandardErrorPath)"
entrypoint="$active_release/apps/api/dist/scripts/start-production.js"
frontend="$active_release/apps/web/dist/index.html"
resolved_release=""
config_json=""
data_dir="unknown"
port="unknown"
public_base_url="unknown"

if [ -d "$active_release" ]; then
  resolved_release="$(cd "$active_release" && pwd -P)"
fi
if [ -x "$node_path" ] && [ -r "$env_file" ] && [ -f "$active_release/scripts/resolve-production-setup-config.mjs" ]; then
  config_json="$(cd "$active_release" && /usr/bin/env NODE_ENV=production MWI_ENV_FILE="$env_file" MWI_ACTIVE_RELEASE_PATH="$active_release" MWI_NODE_PATH="$node_path" "$node_path" scripts/resolve-production-setup-config.mjs application "$env_file" 2>/dev/null || true)"
  if [ -n "$config_json" ]; then
    data_dir="$(config_value "$config_json" dataDir)"
    port="$(config_value "$config_json" port)"
    public_base_url="$(config_value "$config_json" publicBaseUrl)"
  fi
fi

printf 'MWI macOS production diagnostic\n\n'
printf 'Service: system/%s\n' "$label"
printf 'Plist: %s\n' "$plist_path"
printf 'Node path: %s [%s]\n' "$node_path" "$([ -x "$node_path" ] && printf OK || printf MISSING)"
printf 'WorkingDirectory: %s [%s]\n' "$working_directory" "$([ -d "$working_directory" ] && printf OK || printf MISSING)"
printf 'Persistent env: %s [%s]\n' "$env_file" "$([ -r "$env_file" ] && printf OK || printf MISSING)"
printf 'Current link: %s [%s]\n' "$active_release" "$([ -L "$active_release" ] && printf OK || printf MISSING)"
printf 'Resolved release: %s\n' "${resolved_release:-BROKEN}"
printf 'API entrypoint: %s [%s]\n' "$entrypoint" "$([ -r "$entrypoint" ] && printf OK || printf MISSING)"
printf 'Frontend build: %s [%s]\n' "$frontend" "$([ -r "$frontend" ] && printf OK || printf MISSING)"
printf 'Persistent data: %s\n' "${data_dir:-unknown}"
printf 'Port: %s\n' "${port:-unknown}"
printf 'Public base URL: %s\n' "${public_base_url:-unknown}"
printf 'Stdout log: %s\n' "$stdout_log"
printf 'Stderr log: %s\n\n' "$stderr_log"

printf 'launchd disabled overrides:\n'
/bin/launchctl print-disabled system 2>&1 || true
printf '\nlaunchd status:\n'
/bin/launchctl print "system/$label" 2>&1 || true

printf '\nPort listener:\n'
if [ "$port" != "unknown" ] && [ -n "$port" ]; then
  /usr/sbin/lsof -nP -iTCP:"$port" -sTCP:LISTEN 2>&1 || printf 'none on port %s\n' "$port"
  printf '\nHealth check:\n'
  /usr/bin/curl --fail --silent --show-error "http://127.0.0.1:$port/api/health" >/dev/null 2>&1 \
    && printf 'HEALTHY http://127.0.0.1:%s/api/health\n' "$port" \
    || printf 'UNHEALTHY http://127.0.0.1:%s/api/health\n' "$port"
else
  printf 'Port could not be resolved from the persistent env.\n'
fi

printf '\nRecent stdout:\n'
/usr/bin/tail -n 80 "$stdout_log" 2>/dev/null || true
printf '\nRecent stderr:\n'
/usr/bin/tail -n 80 "$stderr_log" 2>/dev/null || true

printf '\nCloudflare Tunnel:\n'
if /bin/launchctl print "system/$cloudflare_label" >/dev/null 2>&1; then
  printf 'Service: system/%s [LOADED]\n' "$cloudflare_label"
  /bin/launchctl print "system/$cloudflare_label" 2>/dev/null \
    | /usr/bin/awk '/^[[:space:]]*(state|pid) = / { sub(/^[[:space:]]*/, ""); print }'
else
  printf 'Service: system/%s [NOT LOADED]\n' "$cloudflare_label"
fi
printf 'Expected origin: http://127.0.0.1:%s\n' "${port:-unknown}"
printf 'Connector PIDs: '
cloudflare_pids="$(/usr/bin/pgrep -x cloudflared 2>/dev/null | /usr/bin/paste -sd, -)"
[ -n "$cloudflare_pids" ] && printf '%s\n' "$cloudflare_pids" || printf 'none\n'
cloudflare_metrics="$(/usr/bin/curl --fail --silent --max-time 2 "http://127.0.0.1:20241/metrics" 2>/dev/null || true)"
if [ -n "$cloudflare_metrics" ]; then
  printf '%s\n' "$cloudflare_metrics" \
    | /usr/bin/awk '/^cloudflared_tunnel_(ha_connections|request_errors) / { print }'
else
  printf 'Connector metrics: unavailable on 127.0.0.1:20241\n'
fi
printf 'Origin routing is remotely managed for token-installed tunnels; verify it matches Expected origin.\n'
