#!/bin/bash

MWI_LAUNCHD_LABEL="com.inspiredflight.mwi"
MWI_LAUNCHD_PLIST="/Library/LaunchDaemons/$MWI_LAUNCHD_LABEL.plist"

mwi_launchd_fail() {
  printf 'MWI production operation: %s\n' "$1" >&2
  return 1
}

mwi_launchd_load_config() {
  [ "$(uname -s)" = "Darwin" ] || mwi_launchd_fail "This command supports macOS only." || return
  [ "$(id -u)" -eq 0 ] || mwi_launchd_fail "Run this command with sudo." || return
  [ -f "$MWI_LAUNCHD_PLIST" ] || mwi_launchd_fail "The MWI LaunchDaemon is not installed." || return
  /usr/bin/plutil -lint "$MWI_LAUNCHD_PLIST" >/dev/null || mwi_launchd_fail "The MWI LaunchDaemon plist is invalid." || return

  MWI_NODE_PATH="$(/usr/bin/plutil -extract EnvironmentVariables.MWI_NODE_PATH raw -o - "$MWI_LAUNCHD_PLIST")"
  MWI_ENV_FILE="$(/usr/bin/plutil -extract EnvironmentVariables.MWI_ENV_FILE raw -o - "$MWI_LAUNCHD_PLIST")"
  MWI_ACTIVE_RELEASE_PATH="$(/usr/bin/plutil -extract EnvironmentVariables.MWI_ACTIVE_RELEASE_PATH raw -o - "$MWI_LAUNCHD_PLIST")"
  MWI_PRODUCTION_USER="$(/usr/bin/plutil -extract UserName raw -o - "$MWI_LAUNCHD_PLIST")"
  MWI_STDOUT_LOG="$(/usr/bin/plutil -extract StandardOutPath raw -o - "$MWI_LAUNCHD_PLIST")"
  MWI_STDERR_LOG="$(/usr/bin/plutil -extract StandardErrorPath raw -o - "$MWI_LAUNCHD_PLIST")"
  MWI_NPM_PATH="$(dirname "$MWI_NODE_PATH")/npm"
  MWI_RUNTIME_PATH="$(dirname "$MWI_NODE_PATH"):/usr/bin:/bin:/usr/sbin:/sbin"

  [ -x "$MWI_NODE_PATH" ] && [ -x "$MWI_NPM_PATH" ] || mwi_launchd_fail "Installed Node/npm runtime is missing." || return
  [ -r "$MWI_ENV_FILE" ] || mwi_launchd_fail "Persistent production environment is missing: $MWI_ENV_FILE" || return
  [ -L "$MWI_ACTIVE_RELEASE_PATH" ] || mwi_launchd_fail "Active current release link is missing: $MWI_ACTIVE_RELEASE_PATH" || return
  local resolved_release install_root
  resolved_release="$(cd "$MWI_ACTIVE_RELEASE_PATH" 2>/dev/null && pwd -P || true)"
  install_root="$(dirname "$MWI_ACTIVE_RELEASE_PATH")"
  case "$resolved_release/" in "$install_root/releases/"*) ;; *) mwi_launchd_fail "Active current link is broken or does not point to a versioned release." || return;; esac
  [ -f "$MWI_ACTIVE_RELEASE_PATH/apps/api/dist/scripts/start-production.js" ] || mwi_launchd_fail "Production API build is missing." || return
  [ -f "$MWI_ACTIVE_RELEASE_PATH/apps/web/dist/index.html" ] || mwi_launchd_fail "Production frontend build is missing." || return
}

mwi_launchd_run_npm() {
  /usr/bin/sudo -u "$MWI_PRODUCTION_USER" -H /usr/bin/env \
    NODE_ENV=production \
    MWI_ENV_FILE="$MWI_ENV_FILE" \
    MWI_ACTIVE_RELEASE_PATH="$MWI_ACTIVE_RELEASE_PATH" \
    MWI_NODE_PATH="$MWI_NODE_PATH" \
    PATH="$MWI_RUNTIME_PATH" \
    "$MWI_NPM_PATH" --prefix "$MWI_ACTIVE_RELEASE_PATH" "$@"
}

mwi_launchd_resolve_port() {
  cd "$MWI_ACTIVE_RELEASE_PATH" && /usr/bin/sudo -u "$MWI_PRODUCTION_USER" -H /usr/bin/env \
    NODE_ENV=production \
    MWI_ENV_FILE="$MWI_ENV_FILE" \
    MWI_ACTIVE_RELEASE_PATH="$MWI_ACTIVE_RELEASE_PATH" \
    MWI_NODE_PATH="$MWI_NODE_PATH" \
    PATH="$MWI_RUNTIME_PATH" \
    "$MWI_NODE_PATH" --input-type=module -e \
    'const { env } = await import("./apps/api/dist/src/config/env.js"); process.stdout.write(String(env.PORT));'
}

mwi_launchd_loaded() {
  /bin/launchctl print "system/$MWI_LAUNCHD_LABEL" >/dev/null 2>&1
}

mwi_launchd_stop() {
  if mwi_launchd_loaded; then
    /bin/launchctl bootout "system/$MWI_LAUNCHD_LABEL" || {
      mwi_launchd_loaded && return 1
    }
  fi
  local attempt=1
  while [ "$attempt" -le 15 ]; do
    mwi_launchd_loaded || return 0
    [ "$attempt" -eq 15 ] || /bin/sleep 1
    attempt=$((attempt + 1))
  done
  return 1
}

mwi_launchd_wait_port_free() {
  local port="$1"
  local attempt=1
  while [ "$attempt" -le 15 ]; do
    /usr/sbin/lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1 || return 0
    [ "$attempt" -eq 15 ] || /bin/sleep 1
    attempt=$((attempt + 1))
  done
  return 1
}

mwi_launchd_start() {
  /bin/launchctl enable "system/$MWI_LAUNCHD_LABEL" || return 1
  local attempt=1
  local status=0
  while [ "$attempt" -le 3 ]; do
    status=0
    /bin/launchctl bootstrap system "$MWI_LAUNCHD_PLIST" || status=$?
    if mwi_launchd_loaded; then
      /bin/launchctl kickstart "system/$MWI_LAUNCHD_LABEL" || return 1
      return 0
    fi
    printf 'launchd bootstrap attempt %s/3 did not register MWI (exit %s).\n' "$attempt" "$status" >&2
    /bin/launchctl print "system/$MWI_LAUNCHD_LABEL" >&2 2>/dev/null || true
    [ "$attempt" -eq 3 ] || /bin/sleep 1
    attempt=$((attempt + 1))
  done
  return 1
}

mwi_launchd_wait_healthy() {
  local port="$1"
  local health_url="http://127.0.0.1:$port/api/health"
  local attempt=1
  while [ "$attempt" -le 30 ]; do
    /usr/bin/curl --fail --silent --show-error "$health_url" >/dev/null 2>&1 && return 0
    [ "$attempt" -eq 30 ] || /bin/sleep 1
    attempt=$((attempt + 1))
  done
  return 1
}

mwi_launchd_diagnostics() {
  local port="$1"
  printf 'launchd status:\n' >&2
  /bin/launchctl print "system/$MWI_LAUNCHD_LABEL" >&2 2>/dev/null || true
  printf 'Port %s listener:\n' "$port" >&2
  /usr/sbin/lsof -nP -iTCP:"$port" -sTCP:LISTEN >&2 2>/dev/null || printf 'none\n' >&2
  printf 'Recent application logs:\n' >&2
  /usr/bin/tail -n 80 "$MWI_STDOUT_LOG" >&2 2>/dev/null || true
  /usr/bin/tail -n 80 "$MWI_STDERR_LOG" >&2 2>/dev/null || true
}
