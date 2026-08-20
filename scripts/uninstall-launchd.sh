#!/bin/bash
set -euo pipefail

label="com.inspiredflight.mwi"
plist_path="/Library/LaunchDaemons/$label.plist"

fail() {
  printf 'MWI launchd uninstall: %s\n' "$1" >&2
  exit 1
}

[ "$(uname -s)" = "Darwin" ] || fail "This command supports macOS only."
[ "$(id -u)" -eq 0 ] || fail "Run this command with sudo."

if /bin/launchctl print "system/$label" >/dev/null 2>&1; then
  /bin/launchctl bootout "system/$label"
fi
if [ -f "$plist_path" ]; then
  /bin/rm -f "$plist_path"
fi
printf 'Removed only %s. Source code, data, uploads, databases, backups, logs, and environment files were preserved.\n' "$plist_path"
