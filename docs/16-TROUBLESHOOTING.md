# Troubleshooting

| Symptom | Check | Action |
| --- | --- | --- |
| App unavailable | `curl http://127.0.0.1:<PORT>/api/health` and the foreground Node Terminal output | Correct the reported config, storage, or startup failure, then rerun the documented direct Node command. |
| Cloudflare 502 while the Mac health check passes | Tunnel replica list; every active connector must have MWI listening on the configured localhost port | Keep the connector only on the Mac production server. On an unintended Windows connector, run an Administrator PowerShell in the extracted release and execute `powershell -ExecutionPolicy Bypass -File scripts/windows-disable-cloudflare-replica.ps1`. Then confirm the Windows replica disconnects. |
| Cloudflare authenticated but access denied | Verified email and matching MWI account | Create the correct MWI account or correct its email/role. Cloudflare identity alone does not provision a user. |
| Inactive MWI account | Account active state | Reactivate the correct account through user management; do not edit SQLite directly. |
| Google Drive action unavailable | Google connection and document/folder permission | Connect Google from the existing action and grant the source account access. Google is not general app authentication. |
| Migration or preflight fails | `npm run check:production`, `.env`, migration logs | Correct the reported value or migration issue on a backup/copy; do not disable constraints. |
| Storage/PDF health degraded | `MWI_DATA_DIR` permissions, disk, manifest/artifact paths | Stop invasive writes, correct ownership/free space, or restore the matching database-and-artifact backup. |
| Foreground process stopped | The Terminal used to start production | Rerun the documented direct Node command and keep that Terminal open. |

Never delete live SQLite WAL/SHM files, hand-copy published PDFs, expose `/published`, or run demo/test/load commands against production data.

A Cloudflare Tunnel status of Healthy confirms that `cloudflared` reaches Cloudflare; it does not prove that every connector can reach its own local origin. A 502 with a healthy Mac application commonly means another active replica is forwarding to a computer where MWI is not running. Do not share the production tunnel token with development machines. If the token was exposed in a command line, terminal capture, or support transcript, rotate it and update only the Mac connector.
