#!/usr/bin/env bash
set -euo pipefail

script_root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=scripts/lib/macos-release-common.sh
source "$script_root/lib/macos-release-common.sh"

readonly NODE_RUNTIME="$(mwi_default_node_runtime)"
readonly NPM_RUNTIME="$(mwi_default_npm_runtime)"

run_npm() {
  PATH="$(dirname "$NODE_RUNTIME"):${PATH:-/usr/bin:/bin:/usr/sbin:/sbin}" "$NODE_RUNTIME" "$NPM_RUNTIME" "$@"
}

setup_config_value() {
  local json="$1"
  local key="$2"
  printf '%s' "$json" | "$NODE_RUNTIME" -e '
    let input = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => input += chunk);
    process.stdin.on("end", () => {
      const value = JSON.parse(input)[process.argv[1]];
      if (value !== null && value !== undefined) process.stdout.write(String(value));
    });
  ' "$key"
}

read_update_config() {
  local mode="$1"
  local env_file="$2"
  local release_root="${3:-$script_root/..}"
  "$NODE_RUNTIME" "$release_root/scripts/resolve-production-setup-config.mjs" "$mode" "$env_file"
}

release_version_from_filename() {
  local filename="$(basename "$1")"
  [[ "$filename" =~ ^mwi-(v[0-9]+\.[0-9]+\.[0-9]+)(-macos)?(\ \([0-9]+\))?\.zip$ ]] || return 1
  printf '%s\n' "${BASH_REMATCH[1]}"
}

checksum_archive_name_for_zip() {
  local filename="$(basename "$1")"
  filename="${filename%$'\r'}"
  filename="$(printf '%s' "$filename" | sed -E 's/ \([0-9]+\)(\.zip)$/\1/')"
  printf '%s\n' "$filename"
}

decimal_component_compare() {
  local left="$1"
  local right="$2"
  while [[ "${#left}" -gt 1 && "$left" == 0* ]]; do left="${left#0}"; done
  while [[ "${#right}" -gt 1 && "$right" == 0* ]]; do right="${right#0}"; done
  if [[ "${#left}" -gt "${#right}" ]]; then printf '1\n'; return; fi
  if [[ "${#left}" -lt "${#right}" ]]; then printf '%s\n' '-1'; return; fi
  if [[ "$left" > "$right" ]]; then printf '1\n'; return; fi
  if [[ "$left" < "$right" ]]; then printf '%s\n' '-1'; return; fi
  printf '0\n'
}

semantic_version_compare() {
  local left="${1#v}"
  local right="${2#v}"
  local left_major left_minor left_patch right_major right_minor right_patch
  IFS=. read -r left_major left_minor left_patch <<< "$left"
  IFS=. read -r right_major right_minor right_patch <<< "$right"
  local comparison
  for pair in "$left_major:$right_major" "$left_minor:$right_minor" "$left_patch:$right_patch"; do
    local left_part="${pair%%:*}"
    local right_part="${pair##*:}"
    comparison="$(decimal_component_compare "$left_part" "$right_part")"
    if [[ "$comparison" != "0" ]]; then printf '%s\n' "$comparison"; return; fi
  done
  printf '0\n'
}

update_version_status() {
  local current_version="$1"
  local target_version="$2"
  local comparison
  comparison="$(semantic_version_compare "$target_version" "$current_version")"
  if [[ "$comparison" == "0" ]]; then printf 'same\n';
  elif [[ "$comparison" == "-1" ]]; then printf 'downgrade\n';
  else printf 'upgrade\n'; fi
}

checksum_record_for() {
  local checksum_file="$1"
  local archive_name="$2"
  local line filename hash
  local valid_records=0
  local matching_records=0
  CHECKSUM_EXPECTED=""
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    if [[ "$line" =~ ^([[:xdigit:]]{64})[[:space:]]+(\*?)(.+)$ ]]; then
      valid_records=$((valid_records + 1))
      hash="${BASH_REMATCH[1]}"
      filename="${BASH_REMATCH[3]}"
      filename="${filename#./}"
      filename="${filename//\\//}"
      filename="$(basename "$filename")"
      if [[ "$filename" == "$archive_name" ]]; then
        matching_records=$((matching_records + 1))
        CHECKSUM_EXPECTED="$hash"
      fi
    fi
  done < "$checksum_file"
  [[ "$valid_records" -gt 0 ]] || return 2
  [[ "$matching_records" -gt 0 ]] || return 3
  [[ "$matching_records" -eq 1 ]] || return 4
}

verify_release_checksum() {
  local zip_path="$1"
  local checksum_file="$2"
  local expected
  local actual
  checksum_record_for "$checksum_file" "$(checksum_archive_name_for_zip "$zip_path")" || return $?
  expected="$CHECKSUM_EXPECTED"
  actual="$(sha256_file "$zip_path")"
  actual="$(printf '%s' "$actual" | tr '[:upper:]' '[:lower:]')"
  expected="$(printf '%s' "$expected" | tr '[:upper:]' '[:lower:]')"
  [[ "$actual" == "$expected" ]]
}

sha256_file() {
  local hash remainder
  if command -v shasum >/dev/null 2>&1; then
    read -r hash remainder < <(shasum -a 256 "$1")
  elif command -v sha256sum >/dev/null 2>&1; then
    read -r hash remainder < <(sha256sum "$1")
  else
    return 127
  fi
  printf '%s\n' "$hash"
}

append_unique_candidate() {
  local candidate="$1"
  local existing
  for existing in "${DISCOVERY_CANDIDATES[@]:-}"; do
    [[ "$existing" == "$candidate" ]] && return
  done
  DISCOVERY_CANDIDATES+=("$candidate")
}

discover_update_artifacts() {
  local downloads_dir="$1"
  local candidate version selected_version="" comparison
  local -a zip_candidates=()
  local -a checksum_candidates=()
  local -a matching_checksums=()

  RESOLVED_ZIP_PATH=""
  RESOLVED_CHECKSUM_FILE=""
  [[ -d "$downloads_dir" ]] || {
    printf 'ERROR: Downloads directory was not found:\n  %s\n\nNo changes were made to the current MWI installation.\n' "$downloads_dir" >&2
    return 1
  }

  shopt -s nullglob nocaseglob
  for candidate in "$downloads_dir"/mwi-v*.zip; do
    [[ -f "$candidate" ]] || continue
    version="$(release_version_from_filename "$candidate")" || continue
    zip_candidates+=("$candidate")
    if [[ -z "$selected_version" ]]; then
      RESOLVED_ZIP_PATH="$candidate"
      selected_version="$version"
      continue
    fi
    comparison="$(semantic_version_compare "$version" "$selected_version")"
    if [[ "$comparison" == "1" ]]; then
      RESOLVED_ZIP_PATH="$candidate"
      selected_version="$version"
    elif [[ "$comparison" == "0" && "$candidate" != "$RESOLVED_ZIP_PATH" ]]; then
      printf 'ERROR: Multiple MWI release ZIPs have the highest version %s:\n' "$version" >&2
      printf '  %s\n' "$RESOLVED_ZIP_PATH" "$candidate" >&2
      printf '\nRemove the duplicate or pass the intended ZIP and checksum paths explicitly.\n\nNo changes were made.\n' >&2
      shopt -u nullglob nocaseglob
      return 1
    fi
  done
  shopt -u nullglob nocaseglob
  if [[ "${#zip_candidates[@]}" -eq 0 ]]; then
    printf 'ERROR: No MWI release ZIP was found in:\n  %s\n\nExpected a file matching:\n  mwi-v*.zip\n\nNo changes were made.\n' "$downloads_dir" >&2
    return 1
  fi

  DISCOVERY_CANDIDATES=()
  shopt -s nullglob
  for candidate in "$downloads_dir"/[Ss][Hh][Aa]256[Ss][Uu][Mm][Ss] "$downloads_dir"/[Ss][Hh][Aa]256[Ss][Uu][Mm][Ss]*.txt; do
    [[ -f "$candidate" ]] && append_unique_candidate "$candidate"
  done
  shopt -u nullglob
  checksum_candidates=("${DISCOVERY_CANDIDATES[@]}")
  if [[ "${#checksum_candidates[@]}" -eq 0 ]]; then
    printf 'ERROR: MWI release checksum file was not found.\n\nExpected a checksum file in:\n  %s\n\nAccepted names include:\n  SHA256SUMS.txt\n  SHA256SUMS\n  sha256sums.txt\n  SHA256SUMS-*.txt\n\nDownload both release assets from the GitHub release and run this updater again.\n\nNo changes were made to the current MWI installation.\n' "$downloads_dir" >&2
    return 1
  fi
  if [[ "${#checksum_candidates[@]}" -eq 1 ]]; then
    RESOLVED_CHECKSUM_FILE="${checksum_candidates[0]}"
    return 0
  fi
  for candidate in "${checksum_candidates[@]}"; do
    if checksum_record_for "$candidate" "$(checksum_archive_name_for_zip "$RESOLVED_ZIP_PATH")"; then
      matching_checksums+=("$candidate")
    fi
  done
  if [[ "${#matching_checksums[@]}" -eq 1 ]]; then
    RESOLVED_CHECKSUM_FILE="${matching_checksums[0]}"
    return 0
  fi
  printf 'ERROR: Unable to determine one checksum file for %s.\n\nChecksum candidates:\n' "$(basename "$RESOLVED_ZIP_PATH")" >&2
  printf '  %s\n' "${checksum_candidates[@]}" >&2
  printf '\nRemove unrelated checksum files or pass both paths explicitly.\n\nNo changes were made.\n' >&2
  return 1
}

absolute_file_path() {
  local requested="$1"
  local directory
  directory="$(cd "$(dirname "$requested")" && pwd -P)" || return 1
  printf '%s/%s\n' "$directory" "$(basename "$requested")"
}

print_update_preflight() {
  printf '\nMWI UPDATE PREFLIGHT\n\n'
  printf 'Current release: %s\n' "$1"
  printf 'Update archive:  %s\n' "$2"
  printf 'Checksum file:   %s\n' "$3"
  printf 'Target release:  %s\n\n' "$4"
  printf 'Verifying release archive...\n'
}

update_die() {
  printf '%b\n' "$1" >&2
  exit 1
}

resolve_update_arguments() {
  local zip_path="${1:-}"
  local checksum_file="${2:-}"
  if [[ "$#" -eq 0 ]]; then
    discover_update_artifacts "$HOME/Downloads" || return 1
    return 0
  fi
  if [[ "$#" -ne 2 ]]; then
    update_die "Usage:\n  $0\n  $0 /path/to/mwi-v<version>.zip /path/to/SHA256SUMS.txt"
  fi
  [[ -f "$zip_path" && -r "$zip_path" ]] || update_die "ERROR: Release ZIP is missing or unreadable: $zip_path\n\nNo changes were made."
  [[ -f "$checksum_file" && -r "$checksum_file" ]] || update_die "ERROR: Checksum file is missing or unreadable: $checksum_file\n\nNo changes were made."
  RESOLVED_ZIP_PATH="$(absolute_file_path "$zip_path")"
  RESOLVED_CHECKSUM_FILE="$(absolute_file_path "$checksum_file")"
}

validate_zip_entries() {
  local zip_path="$1"
  local entry
  local normalized
  unzip -tq "$zip_path" >/dev/null || return 1
  while IFS= read -r entry; do
    normalized="${entry//\\//}"
    [[ -n "$normalized" ]] || continue
    [[ "$normalized" != /* ]] || return 1
    [[ ! "$normalized" =~ ^[A-Za-z]:/ ]] || return 1
    IFS='/' read -r -a parts <<< "$normalized"
    for part in "${parts[@]}"; do
      [[ "$part" != ".." ]] || return 1
    done
  done < <(unzip -Z1 "$zip_path")
}

validate_zip_has_no_symlinks() {
  local listing
  while IFS= read -r listing; do
    [[ ! "$listing" =~ ^l[rwx-]{9}[[:space:]] ]] || return 1
  done < <(LC_ALL=C unzip -Z -l "$1")
}

preflight_release_contents() (
  set -euo pipefail
  local zip_path="$1"
  local expected_version="$2"
  local temporary_root
  temporary_root="$(mktemp -d "${TMPDIR:-/tmp}/mwi-update-preflight.XXXXXX")"
  trap 'rm -rf "$temporary_root"' EXIT
  extract_verified_release "$zip_path" "$expected_version" "$temporary_root"
)

create_pre_update_backup() {
  local release_root="$1"
  local env_file="$2"
  local output
  local backup_path
  if ! output="$(cd "$release_root" && NODE_ENV=production MWI_ENV_FILE="$env_file" run_npm run db:backup 2>&1)"; then
    printf '%s\n' "$output" >&2
    return 1
  fi
  printf '%s\n' "$output"
  backup_path="$(printf '%s\n' "$output" | sed -n 's/^Production backup created at //p' | tail -n 1)"
  [[ -n "$backup_path" && -f "$backup_path/manifest.json" ]] || return 1
  printf '__MWI_BACKUP_PATH__=%s\n' "$backup_path"
}

extract_verified_release() {
  local zip_path="$1"
  local expected_version="$2"
  local staging_root="$3"
  local extracted_root="$staging_root/mwi-$expected_version"
  mkdir -p "$staging_root"
  unzip -q "$zip_path" -d "$staging_root"
  [[ -d "$extracted_root" ]] || return 1
  [[ "$(find "$staging_root" -mindepth 1 -maxdepth 1 | wc -l | tr -d ' ')" == "1" ]] || return 1
  [[ -z "$(find "$extracted_root" -type l -print -quit)" ]] || return 1
  mwi_validate_release_contents "$extracted_root"
  [[ "$(mwi_release_version_from_package "$extracted_root/package.json")" == "$expected_version" ]]
}

probe_production_entrypoint() {
  local active_release="$1"
  local entrypoint="$active_release/apps/api/dist/scripts/start-production.js"
  local output
  [[ -f "$entrypoint" && -r "$entrypoint" ]] || return 1
  output="$(cd "$active_release" && MWI_MODE_PROBE=1 "$NODE_RUNTIME" "$entrypoint")" || return 1
  [[ "$output" == '{"nodeEnv":"production"}' ]]
}

launchctl_command() {
  sudo launchctl "$@"
}

sleep_seconds() {
  sleep "$1"
}

launchd_service_loaded() {
  launchctl_command print "system/com.inspiredflight.mwi" >/dev/null 2>&1
}

stop_launchd_service() {
  if launchd_service_loaded; then
    launchctl_command bootout "system/com.inspiredflight.mwi" || {
      launchd_service_loaded && return 1
    }
  fi
  local attempt
  for attempt in 1 2 3 4 5; do
    launchd_service_loaded || return 0
    sleep_seconds 1
  done
  return 1
}

start_launchd_service() {
  local plist_path="$1"
  local attempt
  local bootstrap_status
  launchctl_command enable "system/com.inspiredflight.mwi" || return 1
  for attempt in 1 2 3; do
    if launchctl_command bootstrap system "$plist_path"; then bootstrap_status=0; else bootstrap_status=$?; fi
    if launchd_service_loaded; then return 0; fi
    printf 'launchd bootstrap attempt %s/3 did not register the service (exit %s).\n' "$attempt" "$bootstrap_status" >&2
    [[ "$attempt" -eq 3 ]] || sleep_seconds 1
  done
  return 1
}

install_launchd_service() {
  local release_root="$1"
  sudo bash "$release_root/scripts/install-launchd.sh"
}

wait_for_port_free() {
  local port="$1"
  local attempt
  for attempt in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
    if ! lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then return 0; fi
    [[ "$attempt" -eq 15 ]] || sleep_seconds 1
  done
  return 1
}

wait_for_update_health() {
  local health_url="$1"
  local attempt
  for attempt in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30; do
    curl --fail --silent --show-error "$health_url" >/dev/null 2>&1 && return 0
    [[ "$attempt" -eq 30 ]] || sleep_seconds 1
  done
  return 1
}

print_update_diagnostics() {
  local port="$1"
  local stdout_log="$2"
  local stderr_log="$3"
  echo "launchd status:" >&2
  launchctl_command print "system/com.inspiredflight.mwi" >&2 2>/dev/null || true
  echo "Port $port listener:" >&2
  lsof -nP -iTCP:"$port" -sTCP:LISTEN >&2 2>/dev/null || echo "none" >&2
  echo "Recent application logs:" >&2
  tail -n 80 "$stdout_log" >&2 2>/dev/null || true
  tail -n 80 "$stderr_log" >&2 2>/dev/null || true
}

restore_previous_launchd_release() {
  local install_root="$1"
  local previous_release="$2"
  local plist_path="$3"
  local health_url="$4"
  local port="$5"
  stop_launchd_service >/dev/null 2>&1 || true
  wait_for_port_free "$port" || return 1
  mwi_atomic_switch "$install_root" "$previous_release" || return 1
  start_launchd_service "$plist_path" || return 1
  wait_for_update_health "$health_url"
}

main() {
  local zip_path="${1:-}"
  local checksum_file="${2:-}"
  local release_version version_status checksum_status
  local current_release current_version install_root stable_env data_dir log_dir target_release staging_root staged_release
  local backup_output backup_path config_json application_config_json port health_url
  local plist_path="/Library/LaunchDaemons/com.inspiredflight.mwi.plist"
  local stdout_log stderr_log

  resolve_update_arguments "$@" || exit 1
  zip_path="$RESOLVED_ZIP_PATH"
  checksum_file="$RESOLVED_CHECKSUM_FILE"
  release_version="$(release_version_from_filename "$zip_path")" || mwi_die "Release ZIP filename must match mwi-v<major>.<minor>.<patch>.zip. No changes were made."
  for command_name in find mktemp tr unzip; do
    command -v "$command_name" >/dev/null 2>&1 || mwi_die "$command_name is required to verify the release artifact."
  done
  command -v shasum >/dev/null 2>&1 || command -v sha256sum >/dev/null 2>&1 || mwi_die "shasum or sha256sum is required to verify the release artifact."

  install_root="${MWI_INSTALL_ROOT:-$(mwi_default_install_root)}"
  [[ "$install_root" == /* ]] || mwi_die "MWI_INSTALL_ROOT must be an absolute path."
  stable_env="$install_root/.env"
  [[ -f "$stable_env" ]] || mwi_die "Production .env was not found at $stable_env."
  [[ -L "$install_root/current" ]] || mwi_die "Active release link was not found at $install_root/current."
  current_release="$(cd "$install_root/current" && pwd -P)"
  [[ -d "$current_release" && -f "$current_release/package.json" ]] || mwi_die "The active release is not a valid MWI release: $current_release"
  current_version="$(mwi_release_version_from_package "$current_release/package.json")" || mwi_die "Unable to determine the current release version."

  print_update_preflight "$current_version" "$zip_path" "$checksum_file" "$release_version"
  if verify_release_checksum "$zip_path" "$checksum_file"; then
    printf 'SHA-256: OK\n'
  else
    checksum_status=$?
    case "$checksum_status" in
      2) update_die "ERROR: The checksum file is malformed; it contains no valid SHA-256 records.\n\nNo changes were made." ;;
      3) update_die "ERROR: $(basename "$zip_path") is not represented in the checksum file.\n\nNo changes were made." ;;
      4) update_die "ERROR: The checksum file contains multiple records for $(basename "$zip_path").\n\nNo changes were made." ;;
      *) update_die "ERROR: SHA-256 verification failed for $(basename "$zip_path").\n\nNo changes were made." ;;
    esac
  fi
  validate_zip_entries "$zip_path" || mwi_die "Release ZIP is invalid or contains an unsafe path. No changes were made."
  validate_zip_has_no_symlinks "$zip_path" || mwi_die "Release ZIP contains a symbolic link. No changes were made."
  preflight_release_contents "$zip_path" "$release_version" || mwi_die "Release ZIP contents do not form the expected safe MWI release. No changes were made."
  printf 'ZIP safety: OK\n'
  version_status="$(update_version_status "$current_version" "$release_version")"
  if [[ "$version_status" == "same" ]]; then
    printf '\nMWI %s is already installed. No changes were made.\n' "$release_version"
    return 0
  fi
  if [[ "$version_status" == "downgrade" ]]; then
    update_die "ERROR: Refusing to downgrade MWI from $current_version to $release_version. Use the intentional rollback procedure instead.\n\nNo changes were made."
  fi

  [[ "$(uname -s)" == "Darwin" ]] || mwi_die "This update script supports macOS only."
  for command_name in curl lsof sed sudo tail tar; do
    command -v "$command_name" >/dev/null 2>&1 || mwi_die "$command_name is required for production updates."
  done
  [[ -x "$NODE_RUNTIME" ]] || mwi_die "The MWI Node runtime is missing or not executable: $NODE_RUNTIME"
  [[ "$("$NODE_RUNTIME" -p 'process.versions.node.split(".")[0]')" == "24" ]] || mwi_die "The MWI Node runtime must be version 24.x: $NODE_RUNTIME"
  [[ -x "$NPM_RUNTIME" ]] || mwi_die "The MWI npm runtime is missing or not executable: $NPM_RUNTIME"
  echo "Node runtime: $NODE_RUNTIME"

  config_json="$(read_update_config bootstrap "$stable_env")"
  data_dir="$(setup_config_value "$config_json" dataDir)"
  [[ -n "$data_dir" ]] || mwi_die "MWI_DATA_DIR is required."
  log_dir="$(setup_config_value "$config_json" logDir)"
  [[ -n "$log_dir" ]] || log_dir="$data_dir/logs"
  port="$(setup_config_value "$config_json" port)"
  [[ "$data_dir" == /* ]] || mwi_die "MWI_DATA_DIR must be an absolute path."
  mwi_paths_overlap "$install_root" "$data_dir" && mwi_die "MWI_INSTALL_ROOT and MWI_DATA_DIR must be separate paths."
  target_release="$install_root/releases/$release_version"
  [[ "$current_release" == "$install_root/releases/"* ]] || mwi_die "The active release is not using the versioned release layout. Rerun production setup before updating."
  if [[ -e "$target_release" ]]; then
    mwi_remove_nonactive_release "$install_root" "$target_release" || mwi_die "Refusing to replace an active or unsafe release directory: $target_release"
    echo "Removed a non-active target release left by an earlier failed attempt."
  fi
  [[ -f "$plist_path" ]] || mwi_die "The MWI LaunchDaemon plist was not found at $plist_path."
  health_url="http://127.0.0.1:$port/api/health"
  stdout_log="$log_dir/production.stdout.log"
  stderr_log="$log_dir/production.stderr.log"
  curl --fail --silent --show-error "$health_url" >/dev/null || mwi_die "The currently deployed MWI application is not healthy at $health_url. No update preparation was started."

  echo "Preparing $release_version while $current_version remains online..."
  staging_root="$(mktemp -d "$install_root/releases/.staging-${release_version}.XXXXXX")"
  trap "mwi_cleanup_release_staging $(printf '%q' "$install_root") $(printf '%q' "$staging_root") || true" EXIT
  staged_release="$staging_root/mwi-$release_version"
  if ! extract_verified_release "$zip_path" "$release_version" "$staging_root"; then
    mwi_die "Release extraction or content validation failed. The current release is still running and was not changed."
  fi
  chmod 700 "$staged_release"
  mwi_link_release_env "$staged_release" "$stable_env"

  if ! (cd "$staged_release" && run_npm ci); then
    mwi_die "npm ci failed. The current release is still running and was not changed."
  fi
  if ! (cd "$staged_release" && run_npm run build); then
    mwi_die "Build failed. The current release is still running and was not changed."
  fi
  application_config_json="$(read_update_config application "$stable_env" "$staged_release")"
  [[ "$(setup_config_value "$application_config_json" dataDir)" == "$data_dir" ]] || mwi_die "The application dotenv parser resolved MWI_DATA_DIR differently from the updater. Correct .env and rerun the update."
  [[ "$(setup_config_value "$application_config_json" port)" == "$port" ]] || mwi_die "The application dotenv parser resolved PORT differently from the updater. Correct .env and rerun the update."
  if ! (cd "$staged_release" && NODE_ENV=production MWI_ENV_FILE="$stable_env" run_npm run check:production); then
    mwi_die "Production preflight failed. The current release is still running and was not changed."
  fi
  probe_production_entrypoint "$staged_release" || mwi_die "Production entrypoint probe failed with $NODE_RUNTIME. The current release is still running and was not changed."

  echo "Stopping the MWI LaunchDaemon for cutover..."
  stop_launchd_service || mwi_die "Unable to stop com.inspiredflight.mwi cleanly. The active release link was not changed."
  if ! wait_for_port_free "$port"; then
    echo "ERROR: Production port $port remained occupied after com.inspiredflight.mwi stopped." >&2
    echo "The updater will not terminate the process using that port:" >&2
    lsof -nP -iTCP:"$port" -sTCP:LISTEN >&2 2>/dev/null || true
    start_launchd_service "$plist_path" >/dev/null 2>&1 || true
    mwi_die "Cutover aborted. The active release link was not changed. Resolve the unrelated listener and run the updater again."
  fi

  echo "Creating the matched pre-update production backup while MWI is stopped..."
  if ! backup_output="$(create_pre_update_backup "$current_release" "$stable_env")"; then
    if start_launchd_service "$plist_path" && wait_for_update_health "$health_url"; then
      mwi_die "Production backup failed. The previous release was restarted and is healthy; no migration or release change occurred."
    fi
    print_update_diagnostics "$port" "$stdout_log" "$stderr_log"
    mwi_die "CRITICAL: Production backup failed and the previous release did not recover automatically. No migration or release change occurred."
  fi
  printf '%s\n' "$backup_output" | sed '/^__MWI_BACKUP_PATH__=/d'
  backup_path="$(printf '%s\n' "$backup_output" | sed -n 's/^__MWI_BACKUP_PATH__=//p' | tail -n 1)"
  if [[ -z "$backup_path" ]]; then
    if start_launchd_service "$plist_path" && wait_for_update_health "$health_url"; then
      mwi_die "Production backup path could not be confirmed. The previous release was restarted and is healthy; no migration or release change occurred."
    fi
    print_update_diagnostics "$port" "$stdout_log" "$stderr_log"
    mwi_die "CRITICAL: Production backup path could not be confirmed and the previous release did not recover automatically. No migration or release change occurred."
  fi

  echo "Running the production database migration during downtime..."
  if ! (cd "$staged_release" && NODE_ENV=production MWI_ENV_FILE="$stable_env" run_npm run db:migrate); then
    if start_launchd_service "$plist_path" && wait_for_update_health "$health_url"; then
      mwi_die "Migration failed. The previous release was restarted and is healthy. Pre-update backup: $backup_path"
    fi
    print_update_diagnostics "$port" "$stdout_log" "$stderr_log"
    mwi_die "CRITICAL: Migration failed and the previous release did not recover automatically. The active release link was not changed. Pre-update backup: $backup_path"
  fi
  if ! mv "$staged_release" "$target_release"; then
    if start_launchd_service "$plist_path" && wait_for_update_health "$health_url"; then
      mwi_die "Unable to promote the staged release. The previous release was restarted and is healthy. Pre-update backup: $backup_path"
    fi
    print_update_diagnostics "$port" "$stdout_log" "$stderr_log"
    mwi_die "CRITICAL: Unable to promote the staged release and the previous release did not recover automatically. Pre-update backup: $backup_path"
  fi
  rmdir "$staging_root" 2>/dev/null || true
  if ! mwi_atomic_switch "$install_root" "$target_release" || ! mwi_validate_active_release_link "$install_root" "$target_release"; then
    mwi_atomic_switch "$install_root" "$current_release" >/dev/null 2>&1 || true
    start_launchd_service "$plist_path" >/dev/null 2>&1 || true
    mwi_die "Unable to activate and verify the validated release. The previous current link was restored and its service restart was attempted."
  fi
  if ! install_launchd_service "$target_release" || ! wait_for_update_health "$health_url"; then
    echo "The new release did not become healthy." >&2
    print_update_diagnostics "$port" "$stdout_log" "$stderr_log"
    if restore_previous_launchd_release "$install_root" "$current_release" "$plist_path" "$health_url" "$port"; then
      mwi_die "ERROR: Update to $release_version failed. The previous release $current_version was restored and is healthy. Pre-update backup: $backup_path"
    fi
    mwi_die "CRITICAL: Update to $release_version failed and automatic recovery did not become healthy. The current link points to $current_version. Pre-update backup: $backup_path"
  fi

  echo
  echo "========================================"
  echo "MWI UPDATE COMPLETE"
  echo "========================================"
  echo
  echo "Previous version:"
  echo "$current_version"
  echo
  echo "Current version:"
  echo "$release_version"
  echo
  echo "Release:"
  echo "$target_release"
  echo
  echo "Persistent data:"
  echo "$data_dir"
  echo
  echo "Pre-update backup:"
  echo "$backup_path"
  echo
  echo "Dependencies: OK"
  echo "Migration: OK"
  echo "Build: OK"
  echo "Preflight: OK"
  echo "Application: HEALTHY"
  echo
  echo "No production database or document files were moved."
  echo "Update completed successfully."
}

if [[ "${MWI_UPDATE_SOURCE_ONLY:-0}" != "1" ]]; then
  main "$@"
fi
