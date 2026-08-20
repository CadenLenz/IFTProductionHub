# File storage

All persistent artifacts live beneath `MWI_DATA_DIR`; exact generated filenames are implementation details. Access is through authenticated/authorized API routes, not a public filesystem mount.

`MWI_DATA_DIR` is an absolute server-local directory outside `<MWI_INSTALL_ROOT>/current` and `<MWI_INSTALL_ROOT>/releases`. The SQLite database, all artifact trees, backups, logs (unless another explicit persistent `MWI_LOG_DIR` is configured), and machine-specific `deployment-configuration.txt` resolve beneath persistent machine storage. Production startup validates this separation before creating storage. Release code never owns mutable state.

| Category | Typical controlled area | Access and integrity | Backup/deletion |
| --- | --- | --- | --- |
| Current/historical MWI PDFs | `published/<instruction-id>/...` plus migrated layouts | Publication/version routes; SHA-256 where recorded | Included; archive retains, permanent delete journals/quarantines |
| Shared QC PDFs | `published/qc/<document-id>/...` | One QC document per assembly, used for IPQC when required and final QC; SHA-256 and byte size | Included; separate archive/delete lifecycle |
| Acknowledgement originals | acknowledgement-controlled trees under data root | Assigned/user and management routes; version checksum | Included; retained with history or controlled delete |
| Legacy signed PDFs | signed-artifact controlled trees | Historical authorized signature routes; signed checksum | Included; do not remove while history references them |
| Legacy signature assets/geometry | controlled artifact/database records | Authorized history only | Included with matching graph |
| Deletion quarantine | `pending-deletes/<operation-id>` | Recovery code only; path containment/checksums | Included as live recovery state; never clean manually |
| Backups/manifests | `backups/backup-<timestamp>` | Operators only; SHA-256 manifest, restrictive modes | Excluded from recursive artifact copy; copy off-host |
| Logs | `MWI_LOG_DIR` (default `MWI_DATA_DIR/logs`) | Host administrators and launchd diagnostics | Not application backup content; retain per security policy |

PDF upload handling validates a PDF signature and request-specific limits; QC uploads are capped at 50 MiB. Generated artifacts use randomized/timestamped names and atomic writes where provided. Download code resolves real paths beneath an allowed root and streams with private/no-store responses. `/published` deliberately returns 404.

SQLite rows and artifacts form one consistency boundary. Never rename artifacts by hand, serve the data directory directly, restore only one side, or use filesystem timestamps as business history.

Release ZIPs contain approved Git-tracked application files, required read-only assets, and one generated placeholder-only `.env` for operator configuration. They never contain `.env.example`, the developer's local `.env`, real secrets, databases, PDFs, uploads, documents, backups, logs, runtime caches, generated signatures, or test/demo/load artifacts.
