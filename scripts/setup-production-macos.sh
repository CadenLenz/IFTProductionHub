#!/usr/bin/env bash
set -euo pipefail

readonly NODE_VERSION="24.18.0"
readonly NODE_MAJOR="24"
readonly NPM_VERSION="11.16.0"
readonly PM2_VERSION="7.0.3"
readonly USER_PREFIX="${HOME}/.local"
readonly USER_BIN="${USER_PREFIX}/bin"

source_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
# shellcheck source=scripts/lib/macos-release-common.sh
source "$source_root/scripts/lib/macos-release-common.sh"
readonly NODE_RUNTIME="${USER_BIN}/node"
readonly NPM_RUNTIME="${USER_BIN}/npm"
readonly PM2_RUNTIME="${USER_BIN}/pm2"
readonly PROCESS_NAME="manufacturing-work-instructions"

die() {
  mwi_die "$1"
}

die_env_conflict() {
  local existing_env="$1"
  local new_env="$2"
  echo "A persistent production .env already exists and differs from the one in this extracted release." >&2
  echo >&2
  echo "Existing: $existing_env" >&2
  echo "New: $new_env" >&2
  echo >&2
  echo "For an existing installation, the persistent .env is authoritative." >&2
  echo "For an existing installation, remove the extracted .env and rerun setup." >&2
  echo "For a fresh or partial install with no production state, replace the persistent .env intentionally before rerunning." >&2
  exit 1
}

platform_node_arch() {
  local kernel="$1"
  local machine="$2"
  [[ "$kernel" == "Darwin" ]] || return 1
  case "$machine" in
    arm64) echo "arm64" ;;
    x86_64) echo "x64" ;;
    *) return 1 ;;
  esac
}

node_install_action() {
  [[ "${1:-}" == "$NODE_MAJOR" ]] && echo "keep" || echo "install"
}

pm2_install_action() {
  [[ "${1:-}" == "$PM2_VERSION" ]] && echo "keep" || echo "install"
}

discover_setup_env() {
  local release_root="$1"
  local required="${2:-true}"
  local canonical="$release_root/.env"
  local candidates=(env .env.txt env.txt)
  local found=()
  local candidate

  DISCOVERED_ENV=""

  if [[ -f "$canonical" ]]; then
    echo "[config] Found .env."
    DISCOVERED_ENV="$canonical"
    return 0
  fi
  for candidate in "${candidates[@]}"; do
    [[ -f "$release_root/$candidate" ]] && found+=("$candidate")
  done
  if [[ "${#found[@]}" -eq 1 ]]; then
    mv "$release_root/${found[0]}" "$canonical"
    chmod 600 "$canonical"
    echo "[config] Renamed '${found[0]}' to '.env'."
    DISCOVERED_ENV="$canonical"
    return 0
  fi
  if [[ "${#found[@]}" -gt 1 ]]; then
    die "Ambiguous environment files found in $release_root: ${found[*]}. Keep exactly one of .env, env, .env.txt, or env.txt and rerun setup."
  fi
  if [[ "$required" != "true" ]]; then
    return 0
  fi
  die "Missing .env. Place your configured environment file in: $release_root/.env. If Finder shows it as 'env', place it in the release root and setup will normalize the filename automatically."
}

resolve_env_target() {
  local env_file="$1"
  local link_target
  if [[ ! -L "$env_file" ]]; then
    printf '%s\n' "$env_file"
    return
  fi
  link_target="$(readlink "$env_file")"
  if [[ "$link_target" == /* ]]; then
    printf '%s\n' "$link_target"
  else
    printf '%s\n' "$(cd "$(dirname "$env_file")/$(dirname "$link_target")" && pwd -P)/$(basename "$link_target")"
  fi
}

normalize_setup_env() (
  set -euo pipefail
  local requested_env="$1"
  local env_file
  local env_directory
  local temporary=""
  local prefix
  local has_bom="false"
  local has_crlf="false"

  env_file="$(resolve_env_target "$requested_env")"
  [[ -f "$env_file" ]] || die "The selected .env file is not readable: $env_file"
  prefix="$(LC_ALL=C od -An -N3 -tx1 "$env_file" | tr -d '[:space:]')"
  [[ "$prefix" == "efbbbf" ]] && has_bom="true"
  if ! sed $'s/\r$//' "$env_file" | cmp -s - "$env_file"; then
    has_crlf="true"
  fi
  chmod 600 "$env_file"
  if [[ "$has_bom" == "false" && "$has_crlf" == "false" ]]; then
    return 0
  fi

  env_directory="$(cd "$(dirname "$env_file")" && pwd -P)"
  umask 077
  temporary="$(mktemp "$env_directory/.env.normalize.XXXXXX")"
  trap 'rm -f "${temporary:-}"' EXIT
  if [[ "$has_bom" == "true" ]]; then
    dd if="$env_file" bs=1 skip=3 2>/dev/null
  else
    cat "$env_file"
  fi | sed $'s/\r$//' > "$temporary"
  chmod 600 "$temporary"
  mv -f "$temporary" "$env_file"
  temporary=""
  if [[ "$has_crlf" == "true" ]]; then
    echo "[config] Converted .env from Windows CRLF to Unix LF line endings."
  fi
  if [[ "$has_bom" == "true" ]]; then
    echo "[config] Removed UTF-8 BOM from .env."
  fi
  return 0
)

select_authoritative_setup_env() {
  local release_env="${1:-}"
  local install_root="$2"
  local stable_env="$install_root/.env"
  local resolved_stable_env=""

  SELECTED_ENV=""
  if [[ -f "$stable_env" ]]; then
    normalize_setup_env "$stable_env"
    resolved_stable_env="$(resolve_env_target "$stable_env")"
    if [[ -n "$release_env" ]]; then
      echo "[config] Ignoring the extracted release .env because persistent production configuration already exists."
    fi
    SELECTED_ENV="$resolved_stable_env"
    echo "[config] Using the persistent production .env."
    return 0
  fi

  [[ -n "$release_env" ]] || die "Missing production .env. No persistent configuration exists at $stable_env and no environment file was found in the extracted release."
  normalize_setup_env "$release_env"
  SELECTED_ENV="$(resolve_env_target "$release_env")"
  return 0
}

setup_config_value() {
  local json="$1"
  local key="$2"
  printf '%s' "$json" | node -e '
    let input = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => input += chunk);
    process.stdin.on("end", () => {
      const value = JSON.parse(input)[process.argv[1]];
      if (value !== null && value !== undefined) process.stdout.write(String(value));
    });
  ' "$key"
}

read_setup_config() {
  local mode="$1"
  local env_file="$2"
  local release_root="${3:-$source_root}"
  node "$release_root/scripts/resolve-production-setup-config.mjs" "$mode" "$env_file"
}

default_data_dir() {
  printf '%s\n' "$HOME/Library/Application Support/Manufacturing Work Instructions/data"
}

data_dir_has_production_state() {
  local data_dir="$1"
  local subtree
  local database_file
  [[ -d "$data_dir" ]] || return 1
  for database_file in "$data_dir"/*.sqlite "$data_dir"/*.sqlite-* "$data_dir"/*.db "$data_dir"/*.db-*; do
    [[ -f "$database_file" && -s "$database_file" ]] && return 0
  done
  for subtree in published mwis qc-documents acknowledgement-documents acknowledgements signed-artifacts signed-acknowledgements pending-deletes backups upload-fixtures; do
    if [[ -d "$data_dir/$subtree" ]] && find "$data_dir/$subtree" -type f -print -quit | grep -q .; then
      return 0
    fi
  done
  return 1
}

set_data_dir_assignment() (
  set -euo pipefail
  local env_file="$1"
  local data_dir="$2"
  local env_directory
  local temporary=""
  local escaped

  [[ "$data_dir" != *$'\n'* && "$data_dir" != *$'\r'* ]] || die "MWI_DATA_DIR contains an unsupported line break."
  escaped="${data_dir//\\/\\\\}"
  escaped="${escaped//\"/\\\"}"
  env_directory="$(cd "$(dirname "$env_file")" && pwd -P)"
  umask 077
  temporary="$(mktemp "$env_directory/.env.data-dir.XXXXXX")"
  trap 'rm -f "${temporary:-}"' EXIT
  awk -v replacement="MWI_DATA_DIR=\"$escaped\"" '
    { lines[NR] = $0 }
    /^[[:space:]]*(export[[:space:]]+)?MWI_DATA_DIR[[:space:]]*=/ { assignment[NR] = 1; if (!first) first = NR }
    END {
      inserted = 0
      for (line = 1; line <= NR; line += 1) {
        if (assignment[line]) {
          if (!inserted) { print replacement; inserted = 1 }
        } else print lines[line]
      }
      if (!inserted) print replacement
    }
  ' "$env_file" > "$temporary"
  chmod 600 "$temporary"
  mv -f "$temporary" "$env_file"
  temporary=""
  return 0
)

repair_data_dir() {
  local env_file="$1"
  local configured_data_dir="$2"
  local install_root="$3"
  local safe_default="$4"
  local reason=""

  [[ "$safe_default" == /* ]] || die "The installer safe data directory is not absolute."
  if mwi_paths_overlap "$install_root" "$safe_default" || mwi_paths_overlap "$source_root" "$safe_default"; then
    die "The safe persistent data directory overlaps the configured application install. Choose an MWI_INSTALL_ROOT outside: $safe_default"
  fi
  if [[ -z "$configured_data_dir" ]]; then
    reason="missing"
  elif [[ "$configured_data_dir" != /* ]]; then
    reason="relative"
  elif mwi_paths_overlap "$install_root" "$configured_data_dir" || mwi_paths_overlap "$source_root" "$configured_data_dir"; then
    reason="inside"
  else
    REPAIRED_DATA_DIR="$configured_data_dir"
    return 0
  fi

  if [[ "$reason" == "inside" ]] && data_dir_has_production_state "$configured_data_dir"; then
    die "MWI_DATA_DIR points inside replaceable application code and contains production data. Setup will not move it automatically. Back up and migrate the database and artifact trees together to an absolute directory outside $install_root, update .env, and rerun setup."
  fi
  if data_dir_has_production_state "$safe_default"; then
    die "Fresh setup found existing users, documents, or timing data at the default MWI_DATA_DIR: $safe_default. Nothing was deleted or reused. To create a genuinely fresh application, set MWI_DATA_DIR in the extracted .env to a new empty absolute directory and rerun setup."
  fi
  set_data_dir_assignment "$env_file" "$safe_default"
  case "$reason" in
    missing)
      echo "[config] MWI_DATA_DIR was not configured."
      echo "[config] Using: $safe_default"
      ;;
    relative)
      echo "[config] Replaced relative MWI_DATA_DIR with: $safe_default"
      ;;
    inside)
      echo "[config] MWI_DATA_DIR pointed inside the replaceable application install."
      echo "[config] Using persistent data directory: $safe_default"
      ;;
  esac
  REPAIRED_DATA_DIR="$safe_default"
  return 0
}

session_secret_assignment_status() {
  local env_file="$1"
  awk '
    function trim(value) {
      sub(/^[[:space:]]+/, "", value)
      sub(/[[:space:]]+$/, "", value)
      return value
    }
    /^[[:space:]]*(export[[:space:]]+)?SESSION_SECRET[[:space:]]*=/ {
      count += 1
      value = $0
      sub(/^[[:space:]]*(export[[:space:]]+)?SESSION_SECRET[[:space:]]*=[[:space:]]*/, "", value)
      value = trim(value)
      if (value ~ /^"/) {
        sub(/^"/, "", value)
        sub(/"[[:space:]]*(#.*)?$/, "", value)
      } else if (substr(value, 1, 1) == sprintf("%c", 39)) {
        value = substr(value, 2)
        sub(sprintf("%c[[:space:]]*(#.*)?$", 39), "", value)
      } else {
        sub(/[[:space:]]*#.*/, "", value)
      }
      value = trim(value)
      state = value == "" ? "blank" : (length(value) < 32 ? "short" : "valid")
    }
    END {
      printf "%d %s\n", count, state ? state : "blank"
    }
  ' "$env_file"
}

generate_session_secret() {
  local secret=""
  if command -v openssl >/dev/null 2>&1; then
    secret="$(openssl rand -hex 64 2>/dev/null || true)"
  fi
  if [[ -z "$secret" ]]; then
    command -v od >/dev/null 2>&1 || die "Unable to generate SESSION_SECRET: openssl and od are unavailable."
    secret="$(LC_ALL=C od -An -N64 -tx1 /dev/urandom | tr -d '[:space:]')"
  fi
  [[ "$secret" =~ ^[[:xdigit:]]{128}$ ]] || die "Unable to generate a secure SESSION_SECRET."
  printf '%s\n' "$secret"
}

ensure_session_secret() (
  set -euo pipefail
  local env_file="$1"
  local env_directory
  local status
  local assignment_count
  local assignment_state
  local desired_mode
  local output_file=""
  local secret_file=""

  [[ -f "$env_file" ]] || die "Missing .env. Place the configured .env file in the extracted MWI release root and rerun setup."
  env_directory="$(cd "$(dirname "$env_file")" && pwd -P)"
  status="$(session_secret_assignment_status "$env_file")"
  assignment_count="${status%% *}"
  assignment_state="${status#* }"
  desired_mode="$(mwi_private_env_mode "$env_file")"
  umask 077
  output_file="$(mktemp "$env_directory/.env.session.XXXXXX")"
  trap 'rm -f "${output_file:-}" "${secret_file:-}"' EXIT

  if [[ "$assignment_state" == "valid" ]]; then
    if [[ "$assignment_count" == "1" ]]; then
      rm -f "$output_file"
      output_file=""
    else
      awk '
        { lines[NR] = $0 }
        /^[[:space:]]*(export[[:space:]]+)?SESSION_SECRET[[:space:]]*=/ { assignment[NR] = 1; last = NR }
        END {
          for (line = 1; line <= NR; line += 1) {
            if (!assignment[line] || line == last) print lines[line]
          }
        }
      ' "$env_file" > "$output_file"
      chmod "$desired_mode" "$output_file"
      mv -f "$output_file" "$env_file"
      output_file=""
    fi
    chmod "$desired_mode" "$env_file"
    echo "[config] Session secret already configured."
    return 0
  fi

  secret_file="$(mktemp "$env_directory/.session-secret.XXXXXX")"
  generate_session_secret > "$secret_file"
  chmod 600 "$secret_file"
  awk -v secret_file="$secret_file" '
    BEGIN {
      if ((getline secret < secret_file) <= 0) exit 1
      close(secret_file)
    }
    {
      lines[NR] = $0
      if ($0 ~ /^[[:space:]]*(export[[:space:]]+)?SESSION_SECRET[[:space:]]*=/) {
        assignment[NR] = 1
        if (!first) first = NR
      }
    }
    END {
      inserted = 0
      for (line = 1; line <= NR; line += 1) {
        if (assignment[line]) {
          if (!inserted) {
            print "SESSION_SECRET=" secret
            inserted = 1
          }
        } else {
          print lines[line]
        }
      }
      if (!inserted) print "SESSION_SECRET=" secret
    }
  ' "$env_file" > "$output_file"
  chmod "$desired_mode" "$output_file"
  mv -f "$output_file" "$env_file"
  output_file=""
  rm -f "$secret_file"
  secret_file=""
  echo "[config] Generated new production session secret."
  return 0
)

verify_session_secret() {
  local env_file="$1"
  local announce="${2:-true}"
  local status
  local assignment_count
  local assignment_state
  status="$(session_secret_assignment_status "$env_file")"
  assignment_count="${status%% *}"
  assignment_state="${status#* }"
  [[ "$assignment_count" == "1" && "$assignment_state" == "valid" ]] || \
    die "SESSION_SECRET is not configured exactly once in the persistent production .env."
  if [[ "$announce" == "true" ]]; then
    echo "[config] Session secret: CONFIGURED"
  fi
  return 0
}

set_port_assignment() (
  set -euo pipefail
  local env_file="$1"
  local port="$2"
  local env_directory
  local temporary=""

  [[ "$port" =~ ^[0-9]+$ && "$port" -ge 1 && "$port" -le 65535 ]] || die "PORT must be between 1 and 65535."
  env_directory="$(cd "$(dirname "$env_file")" && pwd -P)"
  umask 077
  temporary="$(mktemp "$env_directory/.env.port.XXXXXX")"
  trap 'rm -f "${temporary:-}"' EXIT
  awk -v replacement="PORT=$port" '
    { lines[NR] = $0 }
    /^[[:space:]]*(export[[:space:]]+)?PORT[[:space:]]*=/ { assignment[NR] = 1 }
    END {
      inserted = 0
      for (line = 1; line <= NR; line += 1) {
        if (assignment[line]) {
          if (!inserted) { print replacement; inserted = 1 }
        } else print lines[line]
      }
      if (!inserted) print replacement
    }
  ' "$env_file" > "$temporary"
  chmod 600 "$temporary"
  if cmp -s "$temporary" "$env_file"; then
    rm -f "$temporary"
  else
    mv -f "$temporary" "$env_file"
  fi
  temporary=""
  return 0
)

adopt_persistent_env() {
  local source_env="$1"
  local stable_env="$2"

  if [[ "$source_env" != "$stable_env" ]]; then
    if [[ ! -f "$stable_env" ]]; then
      mv "$source_env" "$stable_env"
    else
      cmp -s "$source_env" "$stable_env" || die_env_conflict "$stable_env" "$source_env"
      rm -f "$source_env"
    fi
  fi
  chmod 600 "$(resolve_env_target "$stable_env")"
  ensure_session_secret "$stable_env"
  verify_session_secret "$stable_env"
  ADOPTED_ENV="$stable_env"
  return 0
}

install_node() {
  local node_arch="$1"
  local archive_base="node-v${NODE_VERSION}-darwin-${node_arch}"
  local archive_name="${archive_base}.tar.gz"
  local release_url="https://nodejs.org/dist/v${NODE_VERSION}"
  local install_parent="${USER_PREFIX}/share/mwi"
  local install_root="${install_parent}/${archive_base}"
  local temporary
  local expected
  local actual

  for command_name in curl shasum tar; do
    command -v "$command_name" >/dev/null 2>&1 || die "$command_name is required to install the official Node.js runtime."
  done

  if [[ ! -x "${install_root}/bin/node" ]]; then
    temporary="$(mktemp -d "${TMPDIR:-/tmp}/mwi-node.XXXXXX")"
    trap 'rm -rf "${temporary:-}"' EXIT
    echo "Installing official Node.js v${NODE_VERSION} for macOS ${node_arch}..."
    curl --fail --silent --show-error --location "${release_url}/${archive_name}" --output "${temporary}/${archive_name}"
    curl --fail --silent --show-error --location "${release_url}/SHASUMS256.txt" --output "${temporary}/SHASUMS256.txt"
    expected="$(awk -v archive="$archive_name" '$2 == archive { print $1 }' "${temporary}/SHASUMS256.txt")"
    [[ -n "$expected" ]] || die "Node.js did not publish a checksum for ${archive_name}."
    actual="$(shasum -a 256 "${temporary}/${archive_name}" | awk '{ print $1 }')"
    [[ "$actual" == "$expected" ]] || die "Node.js download checksum verification failed."
    tar -xzf "${temporary}/${archive_name}" -C "$temporary"
    mkdir -p "$install_parent"
    if [[ -e "$install_root" ]]; then
      mv "$install_root" "${install_root}.invalid.$(date +%s)"
    fi
    mv "${temporary}/${archive_base}" "$install_root"
    trap - EXIT
    rm -rf "$temporary"
  fi

  mkdir -p "$USER_BIN"
  ln -sfn "${install_root}/bin/node" "${USER_BIN}/node"
  ln -sfn "${install_root}/bin/corepack" "${USER_BIN}/corepack"
  ln -sfn "${install_root}/bin/npm" "${USER_BIN}/npm"
  ln -sfn "${install_root}/bin/npx" "${USER_BIN}/npx"
  refresh_runtime_path
  hash -r
}

refresh_runtime_path() {
  export PATH="${USER_BIN}:/usr/local/bin:/opt/homebrew/bin:${PATH}"
  hash -r
}

ensure_node() {
  local node_arch="$1"
  local current_major=""
  if [[ -x "$NODE_RUNTIME" ]]; then
    current_major="$("$NODE_RUNTIME" -p 'process.versions.node.split(".")[0]' 2>/dev/null || true)"
  fi
  if [[ "$(node_install_action "$current_major")" == "install" ]]; then
    install_node "$node_arch"
  fi
  [[ -x "$NODE_RUNTIME" ]] || die "Node.js installation did not provide the expected runtime: $NODE_RUNTIME"
  [[ "$("$NODE_RUNTIME" -p 'process.versions.node.split(".")[0]')" == "$NODE_MAJOR" ]] || die "Node.js 24.x is required at $NODE_RUNTIME."
}

ensure_npm() {
  local node_arch="$1"
  local current_version=""
  if [[ ! -x "$NPM_RUNTIME" ]]; then
    install_node "$node_arch"
  fi
  if [[ -x "$NPM_RUNTIME" ]]; then
    current_version="$("$NODE_RUNTIME" "$NPM_RUNTIME" --version 2>/dev/null || true)"
  fi
  if [[ "$current_version" != "$NPM_VERSION" ]]; then
    echo "Installing npm ${NPM_VERSION} for the current user..."
    "$NODE_RUNTIME" "$NPM_RUNTIME" install --global --prefix "$USER_PREFIX" "npm@${NPM_VERSION}"
    refresh_runtime_path
  fi
  [[ -x "$NPM_RUNTIME" ]] || die "npm installation did not provide the expected runtime: $NPM_RUNTIME"
  [[ "$("$NODE_RUNTIME" "$NPM_RUNTIME" --version)" == "$NPM_VERSION" ]] || die "npm ${NPM_VERSION} is required at $NPM_RUNTIME."
}

ensure_pm2() {
  local current_version=""
  if [[ -x "$PM2_RUNTIME" ]]; then
    current_version="$(mwi_run_pm2 "$NODE_RUNTIME" "$PM2_RUNTIME" --version 2>/dev/null | tail -n 1 || true)"
  fi
  if [[ "$(pm2_install_action "$current_version")" == "install" ]]; then
    echo "Installing PM2 ${PM2_VERSION} for the current user..."
    "$NODE_RUNTIME" "$NPM_RUNTIME" install --global --prefix "$USER_PREFIX" "pm2@${PM2_VERSION}"
    refresh_runtime_path
  fi
  [[ -x "$PM2_RUNTIME" ]] || die "PM2 installation did not provide the expected runtime: $PM2_RUNTIME"
  [[ "$(mwi_run_pm2 "$NODE_RUNTIME" "$PM2_RUNTIME" --version 2>/dev/null | tail -n 1)" == "$PM2_VERSION" ]] || die "PM2 ${PM2_VERSION} is required at $PM2_RUNTIME."
}

install_project_dependencies() {
  echo "Installing locked project dependencies..."
  if npm ci; then
    return
  fi
  if ! xcode-select -p >/dev/null 2>&1; then
    xcode-select --install >/dev/null 2>&1 || true
    die "npm ci requires Xcode Command Line Tools on this Mac. macOS opened the installer; finish it, then rerun setup."
  fi
  die "npm ci failed. Correct the reported dependency error and rerun setup."
}

configure_pm2_startup() {
  local service_user="${USER:-$(id -un)}"
  local startup_plist="/Library/LaunchDaemons/pm2-${service_user}.plist"
  local startup_path="${USER_BIN}:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
  PM2_STARTUP_COMMAND="sudo env PATH=$(printf '%q' "$startup_path") $(printf '%q' "$PM2_RUNTIME") startup launchd -u $(printf '%q' "$service_user") --hp $(printf '%q' "$HOME")"
  if [[ -f "$startup_plist" ]]; then
    PM2_STARTUP_STATUS="ENABLED"
    return
  fi
  if [[ -t 0 && -t 1 ]]; then
    echo "Configuring PM2 launchd startup (macOS may request your password)..."
    if sudo env PATH="$startup_path" "$PM2_RUNTIME" startup launchd -u "$service_user" --hp "$HOME"; then
      PM2_STARTUP_STATUS="ENABLED"
      return
    fi
  fi
  PM2_STARTUP_STATUS="MANUAL COMMAND REQUIRED"
  return 0
}

pm2_process_snapshot() {
  mwi_pm2_process_snapshot "$NODE_RUNTIME" "$PM2_RUNTIME" "$PROCESS_NAME"
  return 0
}

print_startup_diagnostics() {
  local port="$1"
  local active_release="$2"
  local persistent_env="$3"
  local listener_output=""

  echo >&2
  echo "MWI failed to become healthy." >&2
  echo >&2
  echo "Expected port: $port" >&2
  echo "Node runtime: $NODE_RUNTIME" >&2
  echo "PM2 runtime: $PM2_RUNTIME" >&2
  echo "Active release: $active_release" >&2
  echo "Persistent env: $persistent_env" >&2
  echo >&2
  echo "PM2 status:" >&2
  mwi_run_pm2 "$NODE_RUNTIME" "$PM2_RUNTIME" status "$PROCESS_NAME" >&2 || true
  echo >&2
  if command -v lsof >/dev/null 2>&1; then
    listener_output="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)"
    if [[ -n "$listener_output" ]]; then
      echo "Listening process:" >&2
      printf '%s\n' "$listener_output" >&2
    else
      echo "Listening process: none on port $port" >&2
    fi
  else
    echo "Listening process: not checked (lsof unavailable)" >&2
  fi
  echo >&2
  echo "Recent application logs:" >&2
  mwi_run_pm2 "$NODE_RUNTIME" "$PM2_RUNTIME" logs "$PROCESS_NAME" --lines 75 --nostream >&2 || true
  return 0
}

wait_for_application_health() {
  local health_url="$1"
  local port="$2"
  local active_release="$3"
  local persistent_env="$4"
  local attempts="${5:-30}"
  local delay_seconds="${6:-1}"
  local snapshot
  local state
  local restarts
  local initial_restarts=0
  local attempt

  snapshot="$(pm2_process_snapshot)"
  IFS=$'\t' read -r state initial_restarts _ _ _ <<< "$snapshot"
  for ((attempt = 1; attempt <= attempts; attempt += 1)); do
    if curl --fail --silent --output /dev/null "$health_url"; then
      return 0
    fi
    snapshot="$(pm2_process_snapshot)"
    IFS=$'\t' read -r state restarts _ _ _ <<< "$snapshot"
    if [[ "$state" == "errored" || "$state" == "stopped" || "$restarts" -ge $((initial_restarts + 5)) ]]; then
      print_startup_diagnostics "$port" "$active_release" "$persistent_env"
      mwi_run_pm2 "$NODE_RUNTIME" "$PM2_RUNTIME" delete "$PROCESS_NAME" >/dev/null 2>&1 || true
      return 1
    fi
    if [[ "$attempt" -lt "$attempts" && "$delay_seconds" != "0" ]]; then
      sleep "$delay_seconds"
    fi
  done
  print_startup_diagnostics "$port" "$active_release" "$persistent_env"
  return 1
}

validate_pre_start() {
  local persistent_env="$1"
  local port="$2"
  local data_dir="$3"
  local active_release="$4"
  local config_json="$5"
  local node_runtime="$6"
  local entrypoint="$active_release/apps/api/dist/scripts/start-production.js"

  [[ -f "$persistent_env" ]] || die "Pre-start validation failed: persistent .env is missing at $persistent_env"
  verify_session_secret "$persistent_env" false
  [[ "$(setup_config_value "$config_json" sessionSecretConfigured)" == "true" ]] || die "Pre-start validation failed: SESSION_SECRET must contain at least 32 characters."
  [[ "$port" =~ ^[0-9]+$ && "$port" -ge 1 && "$port" -le 65535 ]] || die "Pre-start validation failed: PORT is invalid."
  [[ "$data_dir" == /* ]] || die "Pre-start validation failed: MWI_DATA_DIR is not absolute."
  [[ -d "$active_release" ]] || die "Pre-start validation failed: active release is missing at $active_release"
  [[ -f "$active_release/apps/web/dist/index.html" ]] || die "Pre-start validation failed: built frontend is missing."
  [[ -x "$node_runtime" ]] || die "Pre-start validation failed: Node runtime is missing or not executable at $node_runtime"
  [[ "$("$node_runtime" -p 'process.versions.node.split(".")[0]')" == "$NODE_MAJOR" ]] || die "Pre-start validation failed: Node runtime is not version 24.x."
  [[ -f "$entrypoint" && -r "$entrypoint" ]] || die "Pre-start validation failed: production API entrypoint is missing or unreadable."
  echo "[config] Production port: $port"
  echo "Node runtime: $node_runtime"
  return 0
}

probe_production_entrypoint() {
  local node_runtime="$1"
  local active_release="$2"
  local entrypoint="$active_release/apps/api/dist/scripts/start-production.js"
  local output

  output="$(cd "$active_release" && MWI_MODE_PROBE=1 "$node_runtime" "$entrypoint")" || die "Production entrypoint probe failed with $node_runtime. PM2 was not started."
  [[ "$output" == '{"nodeEnv":"production"}' ]] || die "Production entrypoint probe returned an unexpected result. PM2 was not started."
  echo "[runtime] Production entrypoint probe: PASS"
  return 0
}

stage_release() {
  local release_version="$1"
  local install_root="$2"
  local target_release="$install_root/releases/$release_version"
  local staging_release

  if [[ -e "$target_release" ]]; then
    [[ "$source_root" != "$target_release" ]] || die "Setup cannot replace the release directory it is currently running from: $target_release"
    if mwi_validate_prepared_release "$target_release"; then
      die "A complete non-active release already exists and was preserved: $target_release"
    fi
    mwi_remove_nonactive_release "$install_root" "$target_release" || die "Refusing to replace an active or unsafe release directory: $target_release"
    echo "[setup] Removed an incomplete non-active release left by an earlier attempt." >&2
  fi
  staging_release="$(mktemp -d "$install_root/releases/.staging-${release_version}.XXXXXX")"
  if ! mwi_copy_release_code "$source_root" "$staging_release"; then
    mwi_cleanup_release_staging "$install_root" "$staging_release" || true
    return 1
  fi
  mwi_link_release_env "$staging_release" "$install_root/.env"
  if ! mwi_validate_release_contents "$staging_release"; then
    mwi_cleanup_release_staging "$install_root" "$staging_release" || true
    return 1
  fi
  printf '%s\n' "$staging_release"
}

main() {
  local kernel
  local machine
  local node_arch
  local release_version
  local config_json
  local application_config_json
  local install_root
  local stable_env
  local install_root_was_relative
  local configured_data_dir
  local safe_default_data_dir
  local env_source
  local release_root
  local data_dir
  local log_dir
  local port
  local public_base_url
  local discovered_release_env
  local target_release
  local staging_release=""
  local release_already_active="false"

  echo "[setup 1/10] Validating this Mac and configuration files..."
  kernel="$(uname -s)"
  machine="$(uname -m)"
  node_arch="$(platform_node_arch "$kernel" "$machine")" || {
    [[ "$kernel" == "Darwin" ]] || die "This setup script supports macOS only."
    die "Unsupported macOS architecture: ${machine}. Supported architectures: arm64, x86_64."
  }
  install_root="${MWI_INSTALL_ROOT:-$(mwi_default_install_root)}"
  [[ "$install_root" == /* ]] || die "MWI_INSTALL_ROOT must be an absolute path."
  stable_env="$install_root/.env"
  DISCOVERED_ENV=""
  if [[ -f "$stable_env" ]]; then
    discover_setup_env "$source_root" false
  else
    discover_setup_env "$source_root" true
  fi
  discovered_release_env="$DISCOVERED_ENV"

  echo "[setup 2/10] Preparing Node.js ${NODE_VERSION} and npm ${NPM_VERSION}..."
  mkdir -p "$USER_BIN"
  refresh_runtime_path
  ensure_node "$node_arch"
  ensure_npm "$node_arch"
  command -v npx >/dev/null 2>&1 || die "The official Node.js installation did not provide npx."
  echo "Node: $("$NODE_RUNTIME" --version)"
  echo "npm: $("$NODE_RUNTIME" "$NPM_RUNTIME" --version)"

  echo "[setup 3/10] Resolving persistent application paths..."
  if [[ ! -f "$install_root/.env" && -n "$discovered_release_env" ]]; then
    normalize_setup_env "$discovered_release_env"
    discovered_release_env="$(resolve_env_target "$discovered_release_env")"
    config_json="$(read_setup_config bootstrap "$discovered_release_env")"
    install_root_was_relative="$(setup_config_value "$config_json" installRootWasRelative)"
    [[ "$install_root_was_relative" != "true" ]] || die "MWI_INSTALL_ROOT must be an absolute path."
    install_root="$(setup_config_value "$config_json" installRoot)"
    [[ -n "$install_root" ]] || install_root="$(mwi_default_install_root)"
  fi
  [[ "$install_root" == /* ]] || die "MWI_INSTALL_ROOT must be an absolute path."
  stable_env="$install_root/.env"
  SELECTED_ENV=""
  select_authoritative_setup_env "$discovered_release_env" "$install_root"
  env_source="$SELECTED_ENV"
  config_json="$(read_setup_config bootstrap "$env_source")"
  install_root_was_relative="$(setup_config_value "$config_json" installRootWasRelative)"
  [[ "$install_root_was_relative" != "true" ]] || die "MWI_INSTALL_ROOT must be an absolute path."
  install_root="$(setup_config_value "$config_json" installRoot)"
  [[ -n "$install_root" ]] || install_root="$(mwi_default_install_root)"
  [[ "$install_root" == /* ]] || die "MWI_INSTALL_ROOT must be an absolute path."
  stable_env="$install_root/.env"
  configured_data_dir="$(setup_config_value "$config_json" dataDir)"
  safe_default_data_dir="$(default_data_dir)"
  REPAIRED_DATA_DIR=""
  repair_data_dir "$env_source" "$configured_data_dir" "$install_root" "$safe_default_data_dir"
  data_dir="$REPAIRED_DATA_DIR"
  [[ "$data_dir" == /* ]] || die "MWI_DATA_DIR must resolve to an absolute path outside the install root."
  mwi_paths_overlap "$install_root" "$data_dir" && die "MWI_INSTALL_ROOT and MWI_DATA_DIR must be separate paths."
  chmod 600 "$(resolve_env_target "$env_source")"
  config_json="$(read_setup_config bootstrap "$env_source")"
  port="$(setup_config_value "$config_json" port)"
  set_port_assignment "$env_source" "$port"
  config_json="$(read_setup_config bootstrap "$env_source")"
  data_dir="$(setup_config_value "$config_json" dataDir)"
  log_dir="$(setup_config_value "$config_json" logDir)"
  [[ -n "$log_dir" ]] || log_dir="${data_dir}/logs"
  port="$(setup_config_value "$config_json" port)"
  public_base_url="$(setup_config_value "$config_json" publicBaseUrl)"
  [[ "$data_dir" == /* ]] || die "MWI_DATA_DIR must be an absolute path outside the install root."
  [[ "$log_dir" == /* ]] || die "MWI_LOG_DIR must be an absolute path when configured."
  mwi_paths_overlap "$install_root" "$data_dir" && die "MWI_INSTALL_ROOT and MWI_DATA_DIR must be separate paths."

  echo "[setup 4/10] Adopting the stable production configuration..."
  release_version="$(mwi_release_version_from_package "$source_root/package.json")" || die "Unable to determine the release version."
  mkdir -p "$install_root/releases"
  chmod 700 "$install_root" "$install_root/releases"
  ADOPTED_ENV=""
  adopt_persistent_env "$env_source" "$stable_env"
  env_source="$ADOPTED_ENV"
  config_json="$(read_setup_config bootstrap "$env_source")"
  [[ "$(setup_config_value "$config_json" sessionSecretConfigured)" == "true" ]] || die "SESSION_SECRET must contain at least 32 characters in the persistent production .env."
  port="$(setup_config_value "$config_json" port)"
  set_port_assignment "$env_source" "$port"
  config_json="$(read_setup_config bootstrap "$env_source")"
  data_dir="$(setup_config_value "$config_json" dataDir)"
  log_dir="$(setup_config_value "$config_json" logDir)"
  [[ -n "$log_dir" ]] || log_dir="${data_dir}/logs"
  port="$(setup_config_value "$config_json" port)"
  public_base_url="$(setup_config_value "$config_json" publicBaseUrl)"

  target_release="$install_root/releases/$release_version"
  if [[ -e "$target_release" ]] && mwi_release_is_active "$install_root" "$target_release"; then
    mwi_validate_prepared_release "$target_release" || die "The active release is incomplete and will not be deleted: $target_release"
    release_root="$target_release"
    release_already_active="true"
    echo "[setup 5/10] Reusing the complete active ${release_version} release..."
  elif [[ -e "$target_release" ]] && mwi_validate_prepared_release "$target_release" && [[ ! -e "$install_root/current" ]]; then
    release_root="$target_release"
    release_already_active="true"
    echo "[setup 5/10] Reusing the complete prepared ${release_version} release from an interrupted activation..."
  else
    echo "[setup 5/10] Transactionally staging ${release_version} and installing locked dependencies..."
    staging_release="$(stage_release "$release_version" "$install_root")" || die "Staged release is missing required application files. Temporary staging was cleaned automatically."
    trap "mwi_cleanup_release_staging $(printf '%q' "$install_root") $(printf '%q' "$staging_release") || true" EXIT
    release_root="$staging_release"
  fi
  cd "$release_root"
  [[ -f package-lock.json ]] || die "package-lock.json is required."

  if [[ "$release_already_active" != "true" ]]; then
    install_project_dependencies
  fi
  application_config_json="$(read_setup_config application "$env_source" "$release_root")"
  [[ "$(setup_config_value "$application_config_json" dataDir)" == "$data_dir" ]] || die "The application dotenv parser resolved MWI_DATA_DIR differently from setup. Correct .env and rerun setup."
  [[ "$(setup_config_value "$application_config_json" port)" == "$port" ]] || die "The application dotenv parser resolved PORT differently from setup. Correct .env and rerun setup."

  echo "[setup 6/10] Preparing private persistent storage..."
  mwi_create_persistent_directories "$data_dir" "$log_dir"

  echo "[setup 7/10] Migrating the production database..."
  if [[ "$release_already_active" != "true" ]]; then
    NODE_ENV=production MWI_ENV_FILE="$env_source" npm run db:migrate
  else
    echo "[setup] Existing active release already passed migration and build validation."
  fi
  echo "[setup 8/10] Building and checking the production application..."
  if [[ "$release_already_active" != "true" ]]; then
    npm run build
    NODE_ENV=production MWI_ENV_FILE="$env_source" npm run check:production
  fi
  application_config_json="$(read_setup_config application "$env_source" "$release_root")"
  validate_pre_start "$env_source" "$port" "$data_dir" "$release_root" "$application_config_json" "$NODE_RUNTIME"
  probe_production_entrypoint "$NODE_RUNTIME" "$release_root"

  echo "[setup 9/10] Activating the validated production release..."
  if [[ "$release_already_active" != "true" ]]; then
    mv "$staging_release" "$target_release"
    staging_release=""
    release_root="$target_release"
    cd "$release_root"
  fi
  mwi_atomic_switch "$install_root" "$release_root" || die "Unable to activate the validated production release."
  mwi_validate_active_release_link "$install_root" "$release_root" || die "The active current link did not resolve to the fully built versioned release."

  echo "[setup 10/10] Installing and starting the system LaunchDaemon..."
  sudo bash "$install_root/current/scripts/install-launchd.sh"

  echo
  echo "========================================"
  echo "MWI PRODUCTION BOOTSTRAP COMPLETE"
  echo "========================================"
  echo
  echo "Release: $release_root"
  echo "Active release: $install_root/current"
  echo "Environment: $install_root/.env"
  echo "Persistent data: $data_dir"
  echo "Node: $("$NODE_RUNTIME" --version)"
  echo "npm: $("$NODE_RUNTIME" "$NPM_RUNTIME" --version)"
  echo "Database: OK"
  echo "Storage: OK"
  echo "Production build: OK"
  echo "Application: HEALTHY UNDER LAUNCHD"
  echo
  echo "Local origin:"
  echo "http://127.0.0.1:${port}"
  echo
  echo "Production URL:"
  echo "${public_base_url:-Not configured}"
  echo
  echo "Diagnostic: sudo bash \"$install_root/current/scripts/diagnose-production-macos.sh\""
  echo

  "$NODE_RUNTIME" apps/api/dist/scripts/print-deployment-configuration.js
}

if [[ "${MWI_SETUP_SOURCE_ONLY:-0}" != "1" ]]; then
  main "$@"
fi
