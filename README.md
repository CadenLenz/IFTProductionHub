# Manufacturing Work Instructions

MWI is an internal manufacturing workspace for controlled work instructions, production jobs, QC/IPQC review, acknowledgements, and labor timing.

Canonical repository: [CadenLenz/IFTProductionHub](https://github.com/CadenLenz/IFTProductionHub)

## macOS Production Deployment

This is the authoritative production path for a Mac operator. The official `mwi-vX.Y.Z.zip` includes a root `.env` containing placeholders only. You do not need Git, PM2, a repository clone, a separately installed Node runtime, manual cleanup, or manual database/document copying.

### First installation

1. Download the official `mwi-vX.Y.Z.zip` release asset and extract it.
2. Open the included root `.env` in the extracted `mwi-vX.Y.Z` folder and replace its placeholders with the production values. Press `Command + Shift + .` in Finder if hidden files are not visible.
3. In Finder, right-click the extracted folder and choose **New Terminal at Folder**.
4. Run:

   ```bash
   bash scripts/setup-production-macos.sh
   ```

Setup validates macOS, installs or validates Node/npm, adopts the root env on first install, preserves or creates `SESSION_SECRET`, and resolves the external `MWI_DATA_DIR`. It stages into a temporary directory, runs `npm ci`, migration, build, and production preflight, then promotes and activates the release only after every step passes. Failed staging is removed automatically, so rerunning the command is safe. Setup then installs, starts, and health-checks the LaunchDaemon automatically.

Success ends with:

```text
MWI PRODUCTION BOOTSTRAP COMPLETE
Application: HEALTHY UNDER LAUNCHD
```

The release-root env is moved during first setup; that is intentional. The permanent file is `$HOME/Applications/Manufacturing Work Instructions/.env`.

### Persistent production locations

- Env: `$HOME/Applications/Manufacturing Work Instructions/.env`
- Data: `$HOME/Library/Application Support/Manufacturing Work Instructions/data`
- Active code: `$HOME/Applications/Manufacturing Work Instructions/current`
- Versioned releases: `$HOME/Applications/Manufacturing Work Instructions/releases/`
- Logs: `$HOME/Library/Application Support/Manufacturing Work Instructions/data/logs/`
- LaunchDaemon: `/Library/LaunchDaemons/com.inspiredflight.mwi.plist`

### Service and health commands

Read `PORT` from the persistent env without executing the file, then check health:

```bash
PORT="$(sed -nE 's/^[[:space:]]*(export[[:space:]]+)?PORT[[:space:]]*=[[:space:]]*"?([0-9]+)"?.*$/\2/p' "$HOME/Applications/Manufacturing Work Instructions/.env" | tail -n 1)"
curl --fail --show-error "http://127.0.0.1:${PORT}/api/health"
```

Status, force restart, and logs:

```bash
sudo launchctl print system/com.inspiredflight.mwi
sudo launchctl kickstart -k system/com.inspiredflight.mwi
tail -f "$HOME/Library/Application Support/Manufacturing Work Instructions/data/logs/production.stdout.log"
tail -f "$HOME/Library/Application Support/Manufacturing Work Instructions/data/logs/production.stderr.log"
```

Stop for maintenance, then load and start the same installed plist again:

```bash
sudo launchctl bootout system/com.inspiredflight.mwi
sudo launchctl bootstrap system /Library/LaunchDaemons/com.inspiredflight.mwi.plist
```

### Test automatic crash recovery

`RunAtLoad=true`, restart-on-unsuccessful-exit, and a 10-second throttle make this an always-on service. Missing build artifacts are logged once and intentionally stop restart attempts until setup or update repairs the release. On the production Mac:

```bash
pgrep -af start-production.js
pkill -f "apps/api/dist/scripts/start-production.js"
sleep 15
PORT="$(sed -nE 's/^[[:space:]]*(export[[:space:]]+)?PORT[[:space:]]*=[[:space:]]*"?([0-9]+)"?.*$/\2/p' "$HOME/Applications/Manufacturing Work Instructions/.env" | tail -n 1)"
curl --fail --show-error "http://127.0.0.1:${PORT}/api/health"
```

Expected: health returns automatically; no manual `kickstart` is needed.

To test boot startup, run `sudo reboot`. After the Mac returns, rerun the two-line `PORT=...` and `curl` health command above. MWI should already be running without a user login shell.

### Edit production configuration

```bash
open -a TextEdit "$HOME/Applications/Manufacturing Work Instructions/.env"
NODE_ENV=production MWI_ENV_FILE="$HOME/Applications/Manufacturing Work Instructions/.env" "$HOME/.local/bin/npm" --prefix "$HOME/Applications/Manufacturing Work Instructions/current" run check:production
sudo launchctl kickstart -k system/com.inspiredflight.mwi
```

### Update from the next official ZIP

Download the new `mwi-vX.Y.Z.zip` and `SHA256SUMS.txt` assets into `Downloads`, extract the ZIP, open Terminal in the newly extracted folder, and run:

```bash
bash scripts/update-production-macos.sh
```

The updater selects the highest semantic-versioned MWI ZIP in `Downloads`, finds the checksum file that names it, prints its choices, verifies and validates the archive, and prevents accidental downgrades. Finder duplicate suffixes such as `mwi-vX.Y.Z (1).zip` and `SHA256SUMS (1).txt` are normalized safely, and checksum records may include a directory prefix. It keeps the current LaunchDaemon online while it installs dependencies, builds, and preflights the staged release. Only then does it boot out MWI, wait for the configured port to become free, create a matched SQLite-and-artifact backup while writes are quiesced, migrate with the persistent `.env`, atomically change and verify `current`, install the new release's launchd definition, enable/bootstrap launchd, and health-check the new release. If startup fails, it prints diagnostics and restores the previous code release.

Code rollback does not reverse database migrations. If the updater restores the previous code and it becomes healthy, retain the pre-update backup but do not restore it. If the previous code cannot start because the migrated schema is incompatible, restore the printed pre-update backup with the launchd-aware restore command below before serving traffic again.

The operator does not run `scripts/restart-production.sh` or manually stop MWI during a normal update; the updater manages the launchd cutover itself.

If automatic discovery cannot determine one safe pair, pass both paths explicitly:

```bash
bash scripts/update-production-macos.sh \
  "$HOME/Downloads/mwi-vX.Y.Z.zip" \
  "$HOME/Downloads/SHA256SUMS.txt"
```

### Backup, Cloudflare, and troubleshooting

Create a matched production backup (stored beneath `MWI_DATA_DIR/backups`) with:

```bash
sudo bash "$HOME/Applications/Manufacturing Work Instructions/current/scripts/backup-production.sh"
```

This briefly stops only `com.inspiredflight.mwi`, confirms the production port is free, backs up the matched SQLite and artifact set, then bootstraps and health-checks MWI. See [Backup and restore](docs/13-BACKUP-AND-RESTORE.md) before restoring. The Cloudflare connector is separate from MWI; if already installed, check it with `sudo launchctl print system/com.cloudflare.cloudflared`. Treat any Cloudflare service-install token as a secret.

Compact diagnostics:

```bash
sudo bash "$HOME/Applications/Manufacturing Work Instructions/current/scripts/diagnose-production-macos.sh"
```

The diagnostic reads the port from the persistent env and prints no secret values. Full diagnostics are in [macOS production deployment](docs/04-PRODUCTION-DEPLOYMENT.md).

## Windows production start commands

The single release ZIP contains the same application code for macOS and Windows. On Windows, configure `.env`, then run these commands in PowerShell from the extracted repository:

```powershell
npm ci
npm run build
npm run check:production
npm run start:production
```

Keep that PowerShell window open. Verify the server in another window with `curl.exe http://127.0.0.1:<PORT>/api/health`, replacing `<PORT>` with the value in `.env`. Windows service management is intentionally not included in the release.

## Stack and capabilities

- React, TypeScript, Vite, and Astryx UI components
- Node.js, Express, TypeScript, and SQLite
- Immutable server-held MWI, QC/IPQC, and acknowledgement PDFs
- Production ownership, active labor timing, page timing, and Engineering analytics
- Google Drive/Docs import and PDF export
- Cloudflare Access authentication with roles stored in the MWI database

Google OAuth grants Drive/Docs API access only; it is not the production application login.

## Repository

- Clone: `git clone https://github.com/CadenLenz/IFTProductionHub.git`
- `apps/web` — browser application
- `apps/api` — API, schema, migrations, services, and tests
- `scripts` — setup, deployment, backup/restore, packaging, and development tools
- `docs` — project architecture and operating guides

## Development

Use Node 24 from `.nvmrc`:

```bash
npm ci
npm run env:init
npm run migrate
npm run dev
```

Use local/test data only. See [local development](docs/03-LOCAL-DEVELOPMENT.md) and [configuration](docs/05-CONFIGURATION.md).

Production has three deliberately separate layers: the release ZIP contains code and required read-only assets only; `<MWI_INSTALL_ROOT>/.env` contains persistent machine configuration and secrets; and the absolute server-local `MWI_DATA_DIR` contains every mutable database, document, signature, upload, backup, log, cache, and generated artifact. Never copy production data into the repository or a release directory. Replacing or deleting a versioned release must not affect `MWI_DATA_DIR`.

## Validate and package

```bash
npm run typecheck
npm test
npm run build
npm run package:release
```

The package command creates one cross-platform `dist-release/mwi-v<version>.zip` plus `dist-release/SHA256SUMS.txt`. Packaging starts from Git-tracked files rather than a source allowlist, excludes runtime/generated/secret paths, substitutes the validated placeholder `.env`, and rejects unsafe names or content. See [testing](docs/17-TESTING.md) and [release process](docs/18-RELEASE-PROCESS.md).

- [Maintainer handoff](docs/00-HANDOFF.md)
- [Architecture](docs/02-ARCHITECTURE.md)
- [Authentication and roles](docs/06-AUTHENTICATION-AND-ROLES.md)
- [macOS deployment](docs/04-PRODUCTION-DEPLOYMENT.md)
- [Backup and restore](docs/13-BACKUP-AND-RESTORE.md)
- [Troubleshooting](docs/16-TROUBLESHOOTING.md)
- [Known limitations](docs/22-KNOWN-LIMITATIONS.md)
