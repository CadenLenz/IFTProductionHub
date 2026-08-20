#!/bin/bash
set -euo pipefail

label="com.inspiredflight.mwi"
plist_path="/Library/LaunchDaemons/$label.plist"
script_dir="$(cd "$(dirname "$0")" && pwd -P)"
source_root="$(cd "$script_dir/.." && pwd -P)"
temp_plist=""
previous_plist=""

fail() {
  printf 'MWI launchd install: %s\n' "$1" >&2
  exit 1
}

xml_escape() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/"/\&quot;/g' -e "s/'/\&apos;/g"
}

cleanup() {
  [ -z "$temp_plist" ] || rm -f "$temp_plist"
  [ -z "$previous_plist" ] || rm -f "$previous_plist"
}
trap cleanup EXIT

launch_guard_source() {
  printf '%s' 'import fs from "node:fs"; import { pathToFileURL } from "node:url"; const [activeRelease, entrypoint, frontend, dependencies, envFile] = process.argv.slice(1); const required = [[activeRelease, "active release"], [entrypoint, "API production entrypoint"], [frontend, "frontend build"], [dependencies, "production dependencies"], [envFile, "persistent production env"]]; const missing = required.find(([candidate]) => !candidate || !fs.existsSync(candidate)); if (missing) { console.error(`MWI launchd startup blocked: ${missing[1]} is missing: ${missing[0] || "not configured"}`); process.exit(0); } process.chdir(activeRelease); await import(pathToFileURL(entrypoint).href);'
}

render_launchd_plist() {
  local node_path="$1"
  local entrypoint="$2"
  local production_user="$3"
  local active_release="$4"
  local env_file="$5"
  local runtime_path="$6"
  local stdout_log="$7"
  local stderr_log="$8"
  local working_directory="$(dirname "$active_release")"
  local frontend_artifact="$active_release/apps/web/dist/index.html"
  local dependencies="$active_release/node_modules"
  local launch_guard="$(launch_guard_source)"
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml_escape "$node_path")</string>
    <string>--input-type=module</string>
    <string>--eval</string>
    <string>$(xml_escape "$launch_guard")</string>
    <string>$(xml_escape "$active_release")</string>
    <string>$(xml_escape "$entrypoint")</string>
    <string>$(xml_escape "$frontend_artifact")</string>
    <string>$(xml_escape "$dependencies")</string>
    <string>$(xml_escape "$env_file")</string>
  </array>
  <key>UserName</key><string>$(xml_escape "$production_user")</string>
  <key>WorkingDirectory</key><string>$(xml_escape "$working_directory")</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>NODE_ENV</key><string>production</string>
    <key>MWI_ENV_FILE</key><string>$(xml_escape "$env_file")</string>
    <key>MWI_ACTIVE_RELEASE_PATH</key><string>$(xml_escape "$active_release")</string>
    <key>MWI_NODE_PATH</key><string>$(xml_escape "$node_path")</string>
    <key>PATH</key><string>$(xml_escape "$runtime_path")</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$(xml_escape "$stdout_log")</string>
  <key>StandardErrorPath</key><string>$(xml_escape "$stderr_log")</string>
</dict>
</plist>
EOF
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
  ' "$key"
}

launchctl_command() {
  /bin/launchctl "$@"
}

plist_lint_command() {
  /usr/bin/plutil -lint "$1"
}

install_plist_command() {
  /usr/bin/install -o root -g wheel -m 0644 "$1" "$2"
}

health_probe() {
  /usr/bin/curl --fail --silent --show-error "http://127.0.0.1:$port/api/health" >/dev/null 2>&1
}

sleep_seconds() {
  /bin/sleep "$1"
}

wait_for_application_health() {
  local attempts="${1:-30}"
  local attempt=1
  while [ "$attempt" -le "$attempts" ]; do
    health_probe && return 0
    sleep_seconds 1
    attempt=$((attempt + 1))
  done
  return 1
}

print_failure_diagnostics() {
  printf '\nMWI launchd installation failed.\n' >&2
  printf 'Active release: %s\n' "$active_release" >&2
  printf 'Persistent env: %s\n' "$env_file" >&2
  printf 'Persistent data: %s\n' "$data_dir" >&2
  printf 'Expected port: %s\n' "$port" >&2
  printf 'Node runtime: %s\n\n' "$node_path" >&2
  printf '%s\n' 'launchd status:' >&2
  /bin/launchctl print "system/$label" >&2 || true
  printf '\nlaunchd disabled overrides:\n' >&2
  /bin/launchctl print-disabled system >&2 || true
  printf '\nListening process:\n' >&2
  /usr/sbin/lsof -nP -iTCP:"$port" -sTCP:LISTEN >&2 || printf 'none on port %s\n' "$port" >&2
  printf '\nRecent stdout:\n' >&2
  /usr/bin/tail -n 80 "$stdout_log" >&2 2>/dev/null || true
  printf '\nRecent stderr:\n' >&2
  /usr/bin/tail -n 80 "$stderr_log" >&2 2>/dev/null || true
}

wait_for_service_removal() {
  local attempts="${1:-10}"
  local attempt=1
  while [ "$attempt" -le "$attempts" ]; do
    launchctl_command print "system/$label" >/dev/null 2>&1 || return 0
    sleep_seconds 1
    attempt=$((attempt + 1))
  done
  return 1
}

bootstrap_launchd_service() {
  local installed_plist="$1"
  local attempts="${2:-3}"
  local attempt=1
  local bootstrap_status=0

  while [ "$attempt" -le "$attempts" ]; do
    bootstrap_status=0
    launchctl_command bootstrap system "$installed_plist" || bootstrap_status=$?
    if launchctl_command print "system/$label" >/dev/null 2>&1; then
      return 0
    fi
    printf 'MWI launchd install: bootstrap attempt %s/%s did not register the service (exit %s).\n' "$attempt" "$attempts" "$bootstrap_status" >&2
    [ "$attempt" -eq "$attempts" ] || sleep_seconds 1
    attempt=$((attempt + 1))
  done
  return 1
}

restore_previous_launchd_service() {
  local saved_plist="$1"
  local installed_plist="$2"

  [ -n "$saved_plist" ] && [ -f "$saved_plist" ] || return 1
  printf 'MWI launchd install: attempting to restore the previous service.\n' >&2
  install_plist_command "$saved_plist" "$installed_plist" || return 1
  plist_lint_command "$installed_plist" >/dev/null || return 1
  sleep_seconds 1
  bootstrap_launchd_service "$installed_plist" 3
}

load_launchd_service() {
  local installed_plist="$1"
  local saved_plist="${2:-}"

  launchctl_command bootout "system/$label" >/dev/null 2>&1 || true
  if ! wait_for_service_removal 10; then
    printf 'MWI launchd install: existing service did not fully stop.\n' >&2
    print_failure_diagnostics
    [ -z "$saved_plist" ] || install_plist_command "$saved_plist" "$installed_plist" || true
    return 1
  fi
  sleep_seconds 1
  plist_lint_command "$installed_plist" >/dev/null || fail "Installed launchd plist is invalid."
  launchctl_command enable "system/$label" || fail "Unable to enable the MWI LaunchDaemon for future system boots."
  if bootstrap_launchd_service "$installed_plist" 3; then
    return 0
  fi

  print_failure_diagnostics
  if restore_previous_launchd_service "$saved_plist" "$installed_plist"; then
    if wait_for_application_health 30; then
      printf 'MWI launchd install: previous service restored and healthy; the new installation was not applied.\n' >&2
    else
      printf 'MWI launchd install: previous service registered but did not become healthy.\n' >&2
    fi
  else
    printf 'MWI launchd install: unable to restore the previous service automatically.\n' >&2
  fi
  return 1
}

main() {
  [ "$(uname -s)" = "Darwin" ] || fail "This installer supports macOS only."
  [ "$(id -u)" -eq 0 ] || fail "Run this installer with sudo."
  production_user="${SUDO_USER:-}"
  [ -n "$production_user" ] && [ "$production_user" != "root" ] || fail "Run with sudo from the non-root account that owns the production installation."
  /usr/bin/id "$production_user" >/dev/null 2>&1 || fail "The invoking production user does not exist: $production_user"

  production_home="$(/usr/bin/dscl . -read "/Users/$production_user" NFSHomeDirectory 2>/dev/null | sed -n 's/^NFSHomeDirectory:[[:space:]]*//p')"
  [ -n "$production_home" ] && [ "${production_home#/}" != "$production_home" ] || fail "Unable to determine a safe absolute home directory for $production_user."
  [ -d "$production_home" ] || fail "Production user home directory does not exist: $production_home"

  source_parent="$(dirname "$source_root")"
  if [ "$(basename "$source_parent")" = "releases" ]; then
    install_root="$(dirname "$source_parent")"
  else
    install_root="${MWI_INSTALL_ROOT:-$production_home/Applications/Manufacturing Work Instructions}"
  fi
  [ "${install_root#/}" != "$install_root" ] || fail "MWI_INSTALL_ROOT must be absolute."
  active_release="$install_root/current"
  env_file="$install_root/.env"
  [ -L "$active_release" ] || fail "Active release link is missing: $active_release. Run bash scripts/setup-production-macos.sh first."
  active_release_resolved="$(cd "$active_release" 2>/dev/null && pwd -P || true)"
  [ -n "$active_release_resolved" ] && [ -d "$active_release_resolved" ] || fail "Active release link is broken: $active_release"
  case "$active_release_resolved/" in "$install_root/releases/"*) ;; *) fail "Active release must point to a persistent versioned directory under $install_root/releases.";; esac
  [ -f "$active_release_resolved/package.json" ] || fail "Active release is missing package.json: $active_release_resolved"
  [ -r "$env_file" ] || fail "Persistent production environment is missing or unreadable: $env_file. Run setup first."

  preferred_node="$production_home/.local/bin/node"
  preferred_npm="$production_home/.local/bin/npm"
  node_path="$preferred_node"
  npm_path="$preferred_npm"
  [ -n "$node_path" ] && [ "${node_path#/}" != "$node_path" ] && [ -x "$node_path" ] || fail "Unable to resolve an absolute executable Node.js path for $production_user."
  [ -n "$npm_path" ] && [ "${npm_path#/}" != "$npm_path" ] && [ -x "$npm_path" ] || fail "Unable to resolve an absolute executable npm path for $production_user."
  runtime_path="$(dirname "$node_path"):$(dirname "$npm_path"):/usr/bin:/bin:/usr/sbin:/sbin"
  entrypoint="$active_release/apps/api/dist/scripts/start-production.js"
  [ -d "$active_release/node_modules" ] || fail "Production dependencies are missing. Run setup before installing launchd."
  [ -f "$entrypoint" ] && [ -r "$entrypoint" ] || fail "Production API build is missing. Run setup before installing launchd."
  [ -f "$active_release/apps/web/dist/index.html" ] || fail "Production frontend build is missing. Run setup before installing launchd."

  config_json="$(cd "$active_release" && /usr/bin/sudo -u "$production_user" -H /usr/bin/env PATH="$runtime_path" "$node_path" scripts/resolve-production-setup-config.mjs application "$env_file")"
  data_dir="$(config_value "$config_json" dataDir)"
  log_dir="$(config_value "$config_json" logDir)"
  port="$(config_value "$config_json" port)"
  [ -n "$data_dir" ] && [ "${data_dir#/}" != "$data_dir" ] || fail "Persistent MWI_DATA_DIR must be an absolute path."
  [ -n "$log_dir" ] || log_dir="$data_dir/logs"
  [ "${log_dir#/}" != "$log_dir" ] || fail "Production log directory must be absolute."
  case "$data_dir/" in "$active_release/"*) fail "MWI_DATA_DIR must be outside the active release.";; esac

  /bin/mkdir -p "$log_dir"
  /usr/sbin/chown "$production_user" "$log_dir"
  /bin/chmod 700 "$log_dir"
  stdout_log="$log_dir/production.stdout.log"
  stderr_log="$log_dir/production.stderr.log"

  printf 'Revalidating migration and production configuration before launchd installation...\n'
  /usr/bin/sudo -u "$production_user" -H /usr/bin/env NODE_ENV=production MWI_ENV_FILE="$env_file" MWI_ACTIVE_RELEASE_PATH="$active_release" MWI_NODE_PATH="$node_path" PATH="$runtime_path" "$npm_path" --prefix "$active_release" run db:migrate
  /usr/bin/sudo -u "$production_user" -H /usr/bin/env NODE_ENV=production MWI_ENV_FILE="$env_file" MWI_ACTIVE_RELEASE_PATH="$active_release" MWI_NODE_PATH="$node_path" PATH="$runtime_path" "$npm_path" --prefix "$active_release" run check:production

  temp_plist="$(/usr/bin/mktemp -t mwi-launchd.XXXXXX)"
  render_launchd_plist "$node_path" "$entrypoint" "$production_user" "$active_release" "$env_file" "$runtime_path" "$stdout_log" "$stderr_log" > "$temp_plist"
  /usr/bin/plutil -lint "$temp_plist" >/dev/null || fail "Generated launchd plist is invalid."
  if [ -f "$plist_path" ] && plist_lint_command "$plist_path" >/dev/null 2>&1; then
    previous_plist="$(/usr/bin/mktemp -t mwi-launchd-previous.XXXXXX)"
    /bin/cp "$plist_path" "$previous_plist"
  fi
  install_plist_command "$temp_plist" "$plist_path"
  load_launchd_service "$plist_path" "$previous_plist" || return 1
  launchctl_command print "system/$label"

  if wait_for_application_health 30; then
    printf '\nMWI PRODUCTION SETUP COMPLETE\n'
    printf 'Service: system/%s\n' "$label"
    printf 'Active release: %s\n' "$active_release"
    printf 'Persistent env: %s\n' "$env_file"
    printf 'Persistent data: %s\n' "$data_dir"
    printf 'Health: http://127.0.0.1:%s/api/health\n' "$port"
    return 0
  fi
  print_failure_diagnostics
  return 1
}

if [ "${MWI_LAUNCHD_SOURCE_ONLY:-0}" != "1" ]; then
  main "$@"
fi
