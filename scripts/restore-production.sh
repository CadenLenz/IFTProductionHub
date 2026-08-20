#!/bin/bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=launchd-production-common.sh
source "$script_dir/launchd-production-common.sh"
mwi_launchd_load_config

backup_dir="${1:-}"
if [ -z "$backup_dir" ]; then
  echo "Usage: $0 <absolute-backup-directory>" >&2
  exit 1
fi
case "$backup_dir" in /*) ;; *) echo "Restore refused: backup directory must be an absolute path." >&2; exit 1;; esac
[ -f "$backup_dir/manifest.json" ] || { echo "Restore refused: manifest.json was not found in $backup_dir" >&2; exit 1; }
port="$(mwi_launchd_resolve_port)"

echo "This replaces the active database and document storage with:"
echo "  $backup_dir"
echo "The current data directory will be retained as a restore-safety directory."
read -r -p "Type RESTORE to continue: " confirmation
if [ "$confirmation" != "RESTORE" ]; then
  echo "Restore cancelled."
  exit 1
fi

service_stopped=false
service_started=false
recover_service() {
  status=$?
  if [ "$service_stopped" = true ] && [ "$service_started" != true ]; then
    echo "Restore did not complete. Attempting to return MWI to service..." >&2
    if mwi_launchd_start && mwi_launchd_wait_healthy "$port"; then
      echo "MWI recovery succeeded." >&2
    else
      mwi_launchd_diagnostics "$port"
    fi
  fi
  exit "$status"
}
trap recover_service EXIT

echo "Stopping the MWI LaunchDaemon..."
mwi_launchd_stop || { echo "Restore refused: MWI did not stop cleanly." >&2; exit 1; }
service_stopped=true
if ! mwi_launchd_wait_port_free "$port"; then
  echo "Restore refused: port $port remains occupied; no process was terminated." >&2
  /usr/sbin/lsof -nP -iTCP:"$port" -sTCP:LISTEN >&2 2>/dev/null || true
  exit 1
fi

echo "Creating a matched pre-restore backup while MWI is stopped..."
mwi_launchd_run_npm run db:backup
echo "Restoring and verifying the selected database and artifacts..."
mwi_launchd_run_npm run db:restore -- "$backup_dir" --confirm RESTORE
echo "Applying migrations required by the active release..."
mwi_launchd_run_npm run db:migrate
mwi_launchd_run_npm run check:production

echo "Starting the MWI LaunchDaemon..."
mwi_launchd_start
service_started=true
if ! mwi_launchd_wait_healthy "$port"; then
  mwi_launchd_diagnostics "$port"
  exit 1
fi
trap - EXIT
echo "Restore completed successfully. MWI is healthy at http://127.0.0.1:$port/api/health"
