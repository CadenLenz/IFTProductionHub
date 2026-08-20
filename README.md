# IFT Production Hub

IFT Production Hub is Inspired Flight's internal application for manufacturing work instructions, production jobs, QC/IPQC, acknowledgements, and labor reporting.

Repository: [CadenLenz/IFTProductionHub](https://github.com/CadenLenz/IFTProductionHub)

## Production sign-in

Cloudflare Access is required in production. After Cloudflare verifies the user's email, the application opens the matching active account from the Users list. If that email has more than one active account, signing out returns the user to an account selector.

Production users do not sign in with a PIN. Google OAuth is used only when an engineer connects Google Drive/Docs.

## Install on the production Mac

1. Download `mwi-v1.0.0.zip` and `SHA256SUMS.txt` from the GitHub release.
2. Extract the ZIP.
3. Edit the included `.env` and replace every placeholder.
4. Open Terminal in the extracted `mwi-v1.0.0` folder.
5. Run:

   ```bash
   bash scripts/setup-production-macos.sh
   ```

6. Wait for:

   ```text
   MWI PRODUCTION BOOTSTRAP COMPLETE
   Application: HEALTHY UNDER LAUNCHD
   ```

Setup installs the required Node runtime, validates configuration, installs dependencies, migrates, builds, preflights, activates the release, installs the system LaunchDaemon, and checks health. Do not manually start Node or stop the application first.

## Persistent production paths

- Configuration: `$HOME/Applications/Manufacturing Work Instructions/.env`
- Active release: `$HOME/Applications/Manufacturing Work Instructions/current`
- Versioned releases: `$HOME/Applications/Manufacturing Work Instructions/releases/`
- Data: `$HOME/Library/Application Support/Manufacturing Work Instructions/data`
- Logs: `$HOME/Library/Application Support/Manufacturing Work Instructions/data/logs/`
- LaunchDaemon: `/Library/LaunchDaemons/com.inspiredflight.mwi.plist`

The packaged `.env` contains placeholders only. First setup moves it to the persistent configuration path. Updates preserve that persistent file and `MWI_DATA_DIR`.

## Check production

Run the non-secret diagnostic:

```bash
sudo bash "$HOME/Applications/Manufacturing Work Instructions/current/scripts/diagnose-production-macos.sh"
```

The diagnostic reads the port from the persistent env and does not print secret values.

Or read `PORT` from the persistent env and check local health:

```bash
PORT="$(sed -nE 's/^[[:space:]]*(export[[:space:]]+)?PORT[[:space:]]*=[[:space:]]*"?([0-9]+)"?.*$/\2/p' "$HOME/Applications/Manufacturing Work Instructions/.env" | tail -n 1)"
curl --fail --show-error "http://127.0.0.1:${PORT}/api/health"
```

launchd starts the application at boot and restarts it after an unexpected failure:

```bash
sudo launchctl print system/com.inspiredflight.mwi
```

## Update production

1. Download the new release ZIP and its `SHA256SUMS.txt` into `Downloads`.
2. Extract the new ZIP.
3. Open Terminal in the new extracted folder.
4. Run while the current application is still online:

   ```bash
   bash scripts/update-production-macos.sh
   ```

The updater verifies the archive, stages dependencies/build/preflight while production stays online, briefly stops launchd for the matched backup and migration, atomically changes `current`, starts launchd, and reports success only after health passes. It preserves the previous code release. Database migrations are not reversed by a code rollback; follow [Backup and restore](docs/13-BACKUP-AND-RESTORE.md) if the previous code cannot use the migrated database.

## Back up production

```bash
sudo bash "$HOME/Applications/Manufacturing Work Instructions/current/scripts/backup-production.sh"
```

This briefly stops MWI to create a consistent SQLite-and-artifact backup, then starts and health-checks the service. See [Backup and restore](docs/13-BACKUP-AND-RESTORE.md) before restoring.

## Development

Use Node 24 from `.nvmrc` and local/test data only:

```bash
git clone https://github.com/CadenLenz/IFTProductionHub.git
cd IFTProductionHub
npm ci
npm run env:init
npm run migrate
npm run dev
```

Validate with:

```bash
npm run validate
node scripts/verify-docs.mjs
```

## Documentation

- [Maintainer handoff](docs/00-HANDOFF.md)
- [System overview](docs/01-SYSTEM-OVERVIEW.md)
- [Architecture](docs/02-ARCHITECTURE.md)
- [Local development](docs/03-LOCAL-DEVELOPMENT.md)
- [Production deployment](docs/04-PRODUCTION-DEPLOYMENT.md)
- [Configuration](docs/05-CONFIGURATION.md)
- [Authentication and roles](docs/06-AUTHENTICATION-AND-ROLES.md)
- [Document workflows](docs/07-DOCUMENT-WORKFLOWS.md)
- [Production jobs](docs/08-PRODUCTION-JOB-WORKFLOW.md)
- [QC/IPQC](docs/09-QC-AND-IPQC.md)
- [Time tracking](docs/10-TIME-TRACKING.md)
- [Database and migrations](docs/11-DATABASE-AND-MIGRATIONS.md)
- [File storage](docs/12-FILE-STORAGE.md)
- [Backup and restore](docs/13-BACKUP-AND-RESTORE.md)
- [Google Cloud setup](docs/14-GOOGLE-CLOUD-SETUP.md)
- [Cloudflare setup](docs/15-CLOUDFLARE-SETUP.md)
- [Troubleshooting](docs/16-TROUBLESHOOTING.md)
- [Testing](docs/17-TESTING.md)
- [Release process](docs/18-RELEASE-PROCESS.md)
- [Known limitations](docs/22-KNOWN-LIMITATIONS.md)
- [API reference](docs/API.md)
