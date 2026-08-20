#!/bin/bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=launchd-production-common.sh
source "$script_dir/launchd-production-common.sh"
mwi_launchd_load_config

port="$(mwi_launchd_resolve_port)"
mwi_launchd_loaded || { echo "Backup refused: $MWI_LAUNCHD_LABEL is not loaded." >&2; exit 1; }
service_stopped=false
service_started=false

recover_service() {
  status=$?
  if [ "$service_stopped" = true ] && [ "$service_started" != true ]; then
    echo "Attempting to return MWI to service..." >&2
    if mwi_launchd_start && mwi_launchd_wait_healthy "$port"; then
      echo "MWI recovery succeeded." >&2
    else
      mwi_launchd_diagnostics "$port"
    fi
  fi
  exit "$status"
}
trap recover_service EXIT

echo "Stopping MWI briefly to create a matched database and artifact backup..."
mwi_launchd_stop || { echo "Backup refused: MWI did not stop cleanly." >&2; exit 1; }
service_stopped=true
if ! mwi_launchd_wait_port_free "$port"; then
  echo "Backup refused: port $port remains occupied; no process was terminated." >&2
  /usr/sbin/lsof -nP -iTCP:"$port" -sTCP:LISTEN >&2 2>/dev/null || true
  exit 1
fi
mwi_launchd_run_npm run db:backup
echo "Backup complete. Starting MWI..."
mwi_launchd_start
service_started=true
mwi_launchd_wait_healthy "$port" || { mwi_launchd_diagnostics "$port"; exit 1; }
trap - EXIT
echo "MWI is healthy at http://127.0.0.1:$port/api/health"
