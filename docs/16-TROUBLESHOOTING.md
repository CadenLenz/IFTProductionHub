# Troubleshooting

Start with the production diagnostic:

```bash
sudo bash "$HOME/Applications/Manufacturing Work Instructions/current/scripts/diagnose-production-macos.sh"
```

It reports non-secret launchd, release, Node, env, data, port, listener, health, log, and Cloudflare information.

| Symptom | Check | Action |
| --- | --- | --- |
| Local app unavailable | Diagnostic output, `launchctl print`, and persistent logs | Correct the reported env, artifact, Node, storage, or listener problem. Re-run setup/update or `sudo launchctl kickstart -k system/com.inspiredflight.mwi`; do not start Node manually. |
| Service missing after install/update | `/Library/LaunchDaemons/com.inspiredflight.mwi.plist` and diagnostic launchd status | Re-run the supported setup/update command. The installer waits for stale removal, retries bootstrap, and verifies registration before health polling. |
| Cloudflare 502 while local health passes | Tunnel origin and active connector replicas | The origin must be `http://127.0.0.1:<PORT>` using persistent-env `PORT`. Keep only the intended Mac connector unless every replica has the same healthy origin. |
| Cloudflare verified but app access denied | Verified email and active Users-list records | Create or reactivate the correct same-email MWI account. Cloudflare identity does not automatically create an ordinary user. |
| Wrong account opens | Active Users-list records sharing the verified email | Use application sign-out, then select the intended same-email account. Correct duplicate/stale user records through user management. |
| Google Drive action unavailable | Engineer's Google connection and source permission | Connect Google from the Engineering action and grant that Google account access. Google is not application authentication. |
| Update checksum not found | Selected ZIP and checksum filenames/content | Keep both assets in `Downloads`, or pass both absolute paths to `scripts/update-production-macos.sh`. The checksum file must name the selected ZIP; Finder duplicate suffixes are supported. |
| Migration or preflight fails | Persistent `.env`, migration output, and preflight output | Correct the reported problem without editing production data manually. Preparation failures leave the active release online. |
| Storage/PDF health degraded | `MWI_DATA_DIR` permissions, disk space, and backup manifest | Stop invasive writes and restore only a matched database-and-artifact backup if required. |

Never delete live SQLite WAL/SHM files, copy controlled PDFs by hand, expose `/published`, run demo/test/load commands against production data, kill an unknown port owner, or use PM2/manual Node as a production workaround.

If a tunnel token appears in a command line, log, screenshot, or transcript, rotate it and update only the intended Mac connector.
