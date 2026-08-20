#!/usr/bin/env bash

mwi_die() {
  echo "$1" >&2
  exit 1
}

mwi_default_install_root() {
  printf '%s\n' "${HOME}/Applications/Manufacturing Work Instructions"
}

mwi_default_user_bin() {
  printf '%s\n' "${HOME}/.local/bin"
}

mwi_default_node_runtime() {
  printf '%s\n' "$(mwi_default_user_bin)/node"
}

mwi_default_npm_runtime() {
  printf '%s\n' "$(mwi_default_user_bin)/npm"
}

mwi_default_pm2_runtime() {
  printf '%s\n' "$(mwi_default_user_bin)/pm2"
}

mwi_run_pm2() {
  local node_runtime="$1"
  local pm2_runtime="$2"
  shift 2
  PATH="$(dirname "$node_runtime"):/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin" "$pm2_runtime" "$@"
}

mwi_pm2_process_snapshot() {
  local node_runtime="$1"
  local pm2_runtime="$2"
  local process_name="$3"
  mwi_run_pm2 "$node_runtime" "$pm2_runtime" jlist 2>/dev/null | "$node_runtime" -e '
    let input = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => input += chunk);
    process.stdin.on("end", () => {
      try {
        const processEntry = JSON.parse(input).find((entry) => entry.name === process.argv[1]);
        if (!processEntry) return process.stdout.write("missing\t0\t\t\t");
        const status = processEntry.pm2_env?.status ?? "unknown";
        const restarts = Number(processEntry.pm2_env?.restart_time ?? 0);
        const script = processEntry.pm2_env?.pm_exec_path ?? "";
        const interpreter = processEntry.pm2_env?.exec_interpreter ?? "";
        const cwd = processEntry.pm2_env?.pm_cwd ?? "";
        process.stdout.write([status, Number.isFinite(restarts) ? restarts : 0, script, interpreter, cwd].join("\t"));
      } catch {
        process.stdout.write("unknown\t0\t\t\t");
      }
    });
  ' "$process_name" || printf 'unknown\t0\t\t\t'
}

mwi_validate_pm2_process_definition() {
  local node_runtime="$1"
  local pm2_runtime="$2"
  local process_name="$3"
  local active_release="$4"
  local snapshot
  local state
  local restarts
  local actual_script
  local actual_interpreter
  local actual_cwd
  local expected_script="$active_release/apps/api/dist/scripts/start-production.js"

  snapshot="$(mwi_pm2_process_snapshot "$node_runtime" "$pm2_runtime" "$process_name")"
  IFS=$'\t' read -r state restarts actual_script actual_interpreter actual_cwd <<< "$snapshot"
  if [[ "$state" != "missing" && "$actual_script" == "$expected_script" && "$actual_interpreter" == "$node_runtime" && "$actual_cwd" == "$active_release" ]]; then
    return 0
  fi

  echo "PM2 process definition mismatch." >&2
  echo >&2
  echo "Expected script: $expected_script" >&2
  echo "Actual script: ${actual_script:-missing}" >&2
  echo "Expected interpreter: $node_runtime" >&2
  echo "Actual interpreter: ${actual_interpreter:-missing}" >&2
  echo "Expected cwd: $active_release" >&2
  echo "Actual cwd: ${actual_cwd:-missing}" >&2
  if [[ "$state" != "missing" ]]; then
    mwi_run_pm2 "$node_runtime" "$pm2_runtime" delete "$process_name" >/dev/null 2>&1 || true
  fi
  echo "The process was removed before entering a restart loop." >&2
  return 1
}

mwi_start_or_reload_pm2() {
  local node_runtime="$1"
  local pm2_runtime="$2"
  local process_name="$3"
  local active_release="$4"
  local env_file="$5"
  local port="$6"
  local log_dir="$7"
  local snapshot
  local state
  local restarts
  local actual_script
  local actual_interpreter
  local actual_cwd
  local expected_script="$active_release/apps/api/dist/scripts/start-production.js"

  snapshot="$(mwi_pm2_process_snapshot "$node_runtime" "$pm2_runtime" "$process_name")"
  IFS=$'\t' read -r state restarts actual_script actual_interpreter actual_cwd <<< "$snapshot"
  if [[ "$state" == "online" && "$restarts" -lt 100 && "$actual_script" == "$expected_script" && "$actual_interpreter" == "$node_runtime" && "$actual_cwd" == "$active_release" ]]; then
    if (
      export NODE_ENV=production MWI_HOST=127.0.0.1 PORT="$port" MWI_NODE_PATH="$node_runtime" MWI_ACTIVE_RELEASE_PATH="$active_release" MWI_ENV_FILE="$env_file"
      mwi_run_pm2 "$node_runtime" "$pm2_runtime" reload "$process_name" --update-env
    ); then
      mwi_validate_pm2_process_definition "$node_runtime" "$pm2_runtime" "$process_name" "$active_release" || return 1
      return 0
    fi
  fi

  if [[ "$state" != "missing" ]]; then
    mwi_run_pm2 "$node_runtime" "$pm2_runtime" delete "$process_name" >/dev/null 2>&1 || true
  fi
  (
    export NODE_ENV=production MWI_HOST=127.0.0.1 PORT="$port" MWI_NODE_PATH="$node_runtime" MWI_ACTIVE_RELEASE_PATH="$active_release" MWI_ENV_FILE="$env_file"
    mwi_run_pm2 "$node_runtime" "$pm2_runtime" start "$expected_script" \
      --name "$process_name" \
      --interpreter "$node_runtime" \
      --cwd "$active_release" \
      --instances 1 \
      --exec-mode fork \
      --restart-delay 3000 \
      --max-memory-restart 768M \
      --kill-timeout 12000 \
      --listen-timeout 10000 \
      --time \
      --merge-logs \
      --output "$log_dir/application.out.log" \
      --error "$log_dir/application.error.log" \
      --update-env
  ) || return 1
  mwi_validate_pm2_process_definition "$node_runtime" "$pm2_runtime" "$process_name" "$active_release" || return 1
  return 0
}

mwi_release_version_from_package() {
  local package_file="$1"
  local version
  version="$(sed -nE 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"([0-9]+\.[0-9]+\.[0-9]+)".*/\1/p' "$package_file" | head -n 1)"
  [[ -n "$version" ]] || return 1
  printf 'v%s\n' "$version"
}

mwi_validate_version() {
  [[ "$1" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]
}

mwi_paths_overlap() {
  local first="${1%/}/"
  local second="${2%/}/"
  [[ "$first" == "$second"* || "$second" == "$first"* ]]
}

mwi_create_persistent_directories() {
  local data_dir="$1"
  local log_dir="$2"
  local directories
  umask 077
  directories=(
    "$data_dir"
    "$data_dir/published"
    "$data_dir/published/qc"
    "$data_dir/acknowledgement-documents/original"
    "$data_dir/acknowledgement-documents/signed"
    "$data_dir/signed-acknowledgements"
    "$data_dir/pending-deletes"
    "$data_dir/backups"
    "$log_dir"
  )
  mkdir -p "${directories[@]}"
  chmod 700 "${directories[@]}"
}

mwi_private_env_mode() {
  local env_file="$1"
  local mode=""
  if [[ "$(uname -s)" == "Darwin" ]]; then
    mode="$(stat -f '%Lp' "$env_file" 2>/dev/null || true)"
  else
    mode="$(stat -c '%a' "$env_file" 2>/dev/null || true)"
  fi
  case "$mode" in
    000|200|400|600) printf '%s\n' "$mode" ;;
    *) printf '600\n' ;;
  esac
}

mwi_copy_release_code() {
  local source_root="$1"
  local destination_root="$2"
  mkdir -p "$destination_root"
  (
    cd "$source_root"
    tar \
      --exclude='./.env' \
      --exclude='./.git' \
      --exclude='./dist-release' \
      --exclude='./deployment-configuration.txt' \
      --exclude='./current' \
      --exclude='./releases' \
      --exclude='./node_modules' \
      --exclude='./apps/api/dist' \
      --exclude='./apps/web/dist' \
      -cf - .
  ) | (
    cd "$destination_root"
    tar -xf -
  )
}

mwi_release_is_active() {
  local install_root="$1"
  local release_path="$2"
  local resolved_current
  local resolved_release

  [[ -L "$install_root/current" && -d "$release_path" ]] || return 1
  resolved_current="$(cd "$install_root/current" 2>/dev/null && pwd -P)" || return 1
  resolved_release="$(cd "$release_path" 2>/dev/null && pwd -P)" || return 1
  [[ "$resolved_current" == "$resolved_release" ]]
}

mwi_remove_nonactive_release() {
  local install_root="$1"
  local release_path="$2"
  local releases_root="$install_root/releases"

  [[ "$(dirname "$release_path")" == "$releases_root" ]] || return 1
  mwi_validate_version "$(basename "$release_path")" || return 1
  [[ -d "$release_path" && ! -L "$release_path" ]] || return 1
  mwi_release_is_active "$install_root" "$release_path" && return 1
  rm -rf "$release_path"
}

mwi_cleanup_release_staging() {
  local install_root="$1"
  local staging_path="${2:-}"
  local releases_root="$install_root/releases"

  [[ -n "$staging_path" && -d "$staging_path" && ! -L "$staging_path" ]] || return 0
  [[ "$(dirname "$staging_path")" == "$releases_root" ]] || return 1
  [[ "$(basename "$staging_path")" == .staging-v* ]] || return 1
  rm -rf "$staging_path"
}

mwi_link_release_env() {
  local release_root="$1"
  local env_file="$2"
  rm -f "$release_root/.env"
  ln -s "$env_file" "$release_root/.env"
}

mwi_atomic_switch() {
  local install_root="$1"
  local release_path="$2"
  local current_link="$install_root/current"
  local pending_link="$install_root/.current.$$.new"
  local relative_target="releases/$(basename "$release_path")"

  [[ ! -e "$current_link" || -L "$current_link" ]] || return 1
  rm -f "$pending_link"
  ln -s "$relative_target" "$pending_link"
  if [[ "$(uname -s)" == "Darwin" ]]; then
    mv -h -f "$pending_link" "$current_link"
  else
    mv -T -f "$pending_link" "$current_link"
  fi
}

mwi_validate_active_release_link() {
  local install_root="$1"
  local expected_release="$2"
  local current_link="$install_root/current"
  local resolved_current
  local resolved_expected

  [[ -L "$current_link" ]] || return 1
  resolved_current="$(cd "$current_link" 2>/dev/null && pwd -P)" || return 1
  resolved_expected="$(cd "$expected_release" 2>/dev/null && pwd -P)" || return 1
  [[ "$resolved_current" == "$resolved_expected" ]] || return 1
  [[ "$resolved_current" == "$install_root/releases/"* ]] || return 1
  mwi_validate_prepared_release "$current_link"
}

mwi_validate_prepared_release() {
  local release_root="$1"
  mwi_validate_release_contents "$release_root" || return 1
  [[ -r "$release_root/apps/api/dist/scripts/start-production.js" ]] || return 1
  [[ -r "$release_root/apps/web/dist/index.html" ]] || return 1
  [[ -d "$release_root/node_modules" ]] || return 1
}

mwi_validate_release_contents() {
  local release_root="$1"
  local require_current_source="${2:-true}"
  local required=(
    package.json
    package-lock.json
    apps/api/package.json
    apps/api/tsconfig.json
    apps/api/src
    apps/web/index.html
    apps/web/package.json
    apps/web/tsconfig.json
    apps/web/vite.config.ts
    apps/web/src
    scripts/setup-production-macos.sh
    scripts/update-production-macos.sh
    scripts/install-launchd.sh
    scripts/resolve-production-setup-config.mjs
    ecosystem.config.cjs
    .env
  )
  if [[ "$require_current_source" == "true" ]]; then
    required+=(apps/web/src/load/browserLifecycleProbe.ts)
  fi
  local entry
  for entry in "${required[@]}"; do
    [[ -e "$release_root/$entry" ]] || return 1
  done
}
