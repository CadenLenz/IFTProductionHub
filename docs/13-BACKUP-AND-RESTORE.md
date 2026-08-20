# Backup and restore

SQLite and every stored PDF/artifact beneath `MWI_DATA_DIR` are one persistent set. Never restore only the database or copy only the document trees.

## Consistency guarantee

The supported operator backup is a matched, application-quiesced snapshot. It boots out only the system LaunchDaemon `com.inspiredflight.mwi`, confirms launchd no longer has the job, waits for the configured production port to become free, and then creates the SQLite backup plus artifact copies and SHA-256/size manifest. No MWI application write can occur between the database snapshot and artifact copy. The script then bootstraps/kickstarts launchd and reports success only after `/api/health` passes.

Run:

```bash
sudo bash "$HOME/Applications/Manufacturing Work Instructions/current/scripts/backup-production.sh"
```

The completed directory is stored beneath `MWI_DATA_DIR/backups/backup-<timestamp>`. Copy it to protected off-host storage. Directly invoking `npm run db:backup` while MWI is serving traffic still creates a valid SQLite online snapshot, but it does not provide the matched database-and-artifact consistency guarantee and is not the supported production operator procedure.

The ZIP updater uses the same guarantee: preparation remains online, then launchd is stopped and the port is confirmed free before the pre-update backup is created. Migration and release activation happen only after that backup succeeds.

## Restore

Use the active release's script and an absolute backup path:

```bash
sudo bash "$HOME/Applications/Manufacturing Work Instructions/current/scripts/restore-production.sh" \
  "/absolute/path/to/backup-directory"
```

After the `RESTORE` confirmation, the script performs this exact sequence:

1. Read the absolute Node path, persistent env path, active `current` release, production user, and log paths from `/Library/LaunchDaemons/com.inspiredflight.mwi.plist`.
2. Boot out `system/com.inspiredflight.mwi` and wait until `launchctl print` confirms the old job is gone.
3. Wait for the persistent-env production port to become free. It never kills a process; an unexpected listener is reported and restore aborts.
4. Create a matched pre-restore safety backup while MWI is stopped.
5. Verify the selected manifest paths, sizes, and SHA-256 checksums; stage the complete database-and-artifact restore; verify SQLite integrity and foreign keys; and atomically replace the persistent data directory while retaining the prior directory as a restore-safety copy.
6. Apply migrations required by the currently active code release and run production preflight.
7. Enable, bootstrap, verify registration, and kickstart the installed LaunchDaemon.
8. Poll `http://127.0.0.1:<PORT>/api/health`. On failure, print launchd status, the port listener, and recent application logs.

If an error occurs after launchd is stopped, the wrapper attempts to bootstrap and health-check MWI before exiting. A restore never uses PM2, a manually launched Node process, shell startup files, or `Ctrl+C`.

## Code rollback and database migrations

Switching `current` back to an older release rolls back code only. Database migrations are not automatically rolled back, because reversing schema changes without restoring the corresponding artifacts can corrupt the persistent set.

During an update, use the pre-update backup path printed by the updater as follows:

- If automatic code rollback makes the previous release healthy, do not restore the backup. Preserve it until the deployment is accepted.
- If the previous release fails to start and diagnostics indicate its code cannot use the migrated schema, restore the printed pre-update backup before reopening production traffic.
- Restore is also required when a migration or manual recovery partially changed persistent data and the application cannot pass production preflight/health with either code release.

Restoring the pre-update backup returns both the database and artifacts to the instant immediately before migration. Any later persistent changes are intentionally replaced.

## Full Mac loss recovery

1. Reinstall macOS prerequisites and obtain the same or a compatible official MWI release ZIP.
2. Recreate the persistent production `.env` with the same non-secret paths and required secrets; do not use a release placeholder file as a recovered secret source.
3. Run production setup so the absolute Node runtime, versioned release, `current` link, data/log directories, and LaunchDaemon plist are recreated.
4. Keep the newly installed MWI service stopped, copy one complete off-host backup directory onto the Mac outside the data directory being replaced, and run the launchd-aware restore command above.
5. Reinstall or reconnect the one intended Cloudflare Tunnel connector and confirm its origin is `http://127.0.0.1:<PORT>` using the recovered persistent-env port.
6. Verify local health, Cloudflare health, authentication, protected PDF access, acknowledgement artifacts, and a reboot before declaring recovery complete.
