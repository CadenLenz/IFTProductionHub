# macOS production deployment

MWI runs as a Node.js application managed by the system LaunchDaemon `com.inspiredflight.mwi`. Docker, PM2, Git, and a login shell are not part of production runtime.

## First installation from the official ZIP

1. Download and extract the official `mwi-vX.Y.Z.zip`.
2. Edit the included root `.env` in place and replace its placeholders with production values.
3. Open Terminal in that extracted folder.
4. Run this one fail-fast block:

```bash
bash scripts/setup-production-macos.sh
```

Wait for `MWI PRODUCTION BOOTSTRAP COMPLETE`. No manual environment export, plist editing, cleanup, database/PDF move, or Node start is required.

Setup adopts the root `.env` on first install; afterward the persistent `.env` is authoritative. Application code is copied to temporary staging under `releases/`, where locked dependencies, migration, production build, and preflight must all pass before an atomic promotion to `releases/vX.Y.Z` and switch of `current`. Failed staging and incomplete non-active targets are cleaned automatically, while an active release is never deleted. The launchd installer independently reruns migration and production preflight before writing the plist.

## Persistent layout

```text
$HOME/Applications/Manufacturing Work Instructions/
  .env
  current -> releases/vX.Y.Z
  releases/
    vX.Y.Z/

$HOME/Library/Application Support/Manufacturing Work Instructions/data/
  work_instructions.sqlite
  published/
  acknowledgement-documents/
  backups/
  logs/
```

The root `.env` from the extracted ZIP is a placeholder-only operator template. It is normalized to Unix line endings, stripped of a UTF-8 BOM when present, set to mode `0600`, and moved to the persistent location. A missing, blank, or shorter-than-32-character `SESSION_SECRET` is replaced with 128 cryptographically random hexadecimal characters and is never printed. A valid existing value is preserved exactly, and duplicate assignments are collapsed to one.

If `MWI_DATA_DIR` is missing, relative, or points into replaceable code during a fresh setup, it becomes `$HOME/Library/Application Support/Manufacturing Work Instructions/data`. A valid absolute external path is preserved. Existing data is never silently moved, reused as a fresh database, or deleted.

If the persistent `.env` already exists, it is always authoritative. Any release-root `.env` is ignored and left untouched, even when its contents differ, and setup continues with the persistent configuration. When no persistent `.env` exists, setup requires, normalizes, and adopts the release-root file.

## launchd contract

The installed plist is `/Library/LaunchDaemons/com.inspiredflight.mwi.plist`, owned by `root:wheel` with mode `0644`. Its `ProgramArguments` are:

```text
$HOME/.local/bin/node
$HOME/.local/bin/node arguments for the embedded artifact guard
$HOME/Applications/Manufacturing Work Instructions/current/apps/api/dist/scripts/start-production.js
```

The Node arguments implement a small launch guard stored in the plist: it verifies `current`, the API entrypoint, frontend build, dependencies, and persistent env before changing into `current` and importing `start-production.js`. `WorkingDirectory` is the stable `$HOME/Applications/Manufacturing Work Instructions` install root so a broken `current` link can be diagnosed without launchd failing before Node starts. Non-secret environment metadata sets `NODE_ENV=production`, points `MWI_ENV_FILE` to the persistent `.env`, and points `MWI_ACTIVE_RELEASE_PATH` to `current`. Secrets remain only in `.env`.

The installer explicitly runs `launchctl enable system/com.inspiredflight.mwi`, clearing a persistent disabled override before bootstrap. `RunAtLoad` starts MWI immediately and after reboot. `KeepAlive.SuccessfulExit=false` restarts MWI after an unexpected application failure, and the 10-second `ThrottleInterval` prevents an aggressive crash loop. A missing required artifact is logged clearly and exits successfully so launchd does not loop until the deployment is repaired. Logs are written to the configured `MWI_LOG_DIR` or, by default:

```text
$HOME/Library/Application Support/Manufacturing Work Instructions/data/logs/production.stdout.log
$HOME/Library/Application Support/Manufacturing Work Instructions/data/logs/production.stderr.log
```

## Update

Download the official `mwi-vX.Y.Z.zip` and `SHA256SUMS.txt` assets into `Downloads`, extract the ZIP, and run this from the newly extracted folder while production remains online:

```bash
bash scripts/update-production-macos.sh
```

The updater discovers the highest semantic-versioned MWI ZIP and its matching checksum file, including safe Finder duplicate suffixes and checksum directory prefixes. It verifies and validates the archive before mutation, refuses accidental downgrades, and preserves the persistent `.env` and `MWI_DATA_DIR`. The current LaunchDaemon remains online while the new release runs `npm ci`, builds, and passes production preflight. The updater then boots out only `com.inspiredflight.mwi`, waits for the configured port to become free without killing its owner, creates a matched SQLite-and-artifact backup while application writes are stopped, migrates during downtime with the persistent `MWI_ENV_FILE`, atomically changes and verifies `current`, installs the new release's plist, explicitly enables and bootstraps launchd, and polls application health. If the new service fails, it prints launchd/log diagnostics and switches back to the preserved previous code release.

Database migrations are not automatically reversed when code is switched back. The updater prints the pre-update backup path. If the previous release restarts and is healthy, retain that backup and do not restore it. If it cannot become healthy because its schema is incompatible with the migrated database, use the launchd-aware restore procedure in [Backup and restore](13-BACKUP-AND-RESTORE.md) with that pre-update backup.

If discovery reports ambiguous artifacts, pass the intended pair explicitly:

```bash
bash scripts/update-production-macos.sh \
  "$HOME/Downloads/mwi-vX.Y.Z.zip" \
  "$HOME/Downloads/SHA256SUMS.txt"
```

## Remove only the service

```bash
sudo bash "$HOME/Applications/Manufacturing Work Instructions/current/scripts/uninstall-launchd.sh"
```

This removes only the MWI plist. It does not remove code, databases, uploads, documents, logs, backups, or environment files.

## Troubleshooting

```bash
sudo bash "$HOME/Applications/Manufacturing Work Instructions/current/scripts/diagnose-production-macos.sh"
```

The diagnostic prints launchd status and disabled overrides, the current and resolved release, Node/env/data paths, required artifacts, the listener and health result using persistent-env `PORT`, and recent logs. It does not print secret values.

Only one Cloudflare Tunnel connector should serve a route unless every replica can reach the same healthy origin. A healthy connector process alone does not prove its origin is reachable.

Production sign-in is Cloudflare Access only. Each person must have an active MWI user record with the same normalized email. No PIN sign-in or user login shell is required.

For first-time external-service configuration, follow [Google Cloud setup](14-GOOGLE-CLOUD-SETUP.md) and [Cloudflare setup](15-CLOUDFLARE-SETUP.md).
