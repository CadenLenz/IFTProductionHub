# Architecture

## Application

- `apps/web`: React 19, TypeScript, Vite, and Astryx-based UI.
- `apps/api`: Node 24, Express, TypeScript routes/services, SQLite repositories, and migrations.
- Production: the system LaunchDaemon runs one compiled Node/Express process, serving `/api` and `apps/web/dist`.

## Identity and authorization

Cloudflare Access is the production authentication boundary. The backend verifies the signed Access JWT, extracts the verified email, and resolves an active same-email MWI database account and role. Account switching can select only another active record for that verified email. Route middleware and object ownership enforce authorization. Production has no PIN sign-in. Google OAuth is used only for Drive/Docs API access.

## Documents

MWI, QC/IPQC, and acknowledgement files are validated and stored server-side beneath `MWI_DATA_DIR`. Publications are immutable PDF versions with SHA-256 checksums. Files are streamed only through authenticated routes; `/published` is not public.

MWI and QC folders may be imported from Google Drive. Uploaded PDFs follow the same validation, publication, and storage services.

## Production, QC, and timing

SQLite transactions protect job start, ownership, submission, QC claim, and review transitions. Technician intervals open only during active execution. IPQC and final-QC intervals measure active review time; queue and paused time are excluded. Page-view timing is stored separately for assembly drill-down analytics.

## Persistence and deployment

SQLite runs in WAL mode with foreign keys enabled. Database migrations are idempotent and recorded. One application node is supported. The macOS deployment keeps SQLite, PDFs, signed artifacts, backups, and logs outside the extracted release directory under `MWI_DATA_DIR`.

See [configuration](05-CONFIGURATION.md), [database](11-DATABASE-AND-MIGRATIONS.md), [storage](12-FILE-STORAGE.md), and [deployment](04-PRODUCTION-DEPLOYMENT.md).
