# Configuration

Copy `.env.example` to `.env`. Runtime environment values take precedence; repository `.env` then `apps/api/.env` fill missing values. File-based `NODE_ENV` is ignored. Never expose secrets through `VITE_*` variables.

## Production server and storage

| Variable | Requirement | Purpose |
| --- | --- | --- |
| `MWI_INSTALL_ROOT` | Optional setup/update value | Stable macOS application root containing `.env`, `releases/`, and `current`; defaults to `~/Applications/Manufacturing Work Instructions`. Must be separate from `MWI_DATA_DIR`. |
| `MWI_HOST` | Required by preflight | Bind address; use `127.0.0.1` behind the local tunnel. |
| `PORT` | Setup-normalized | Authoritative local HTTP port used by setup, the application, and health checks. Defaults to the application's production default `3000` when absent. |
| `PUBLIC_BASE_URL` | Required | Public HTTPS origin, without trailing slash. |
| `MWI_DATA_DIR` | Setup-normalized | Persistent SQLite, PDF, acknowledgement, deletion-journal, and backup root outside release code. On first setup, a missing, blank, relative, or install-local value is replaced with `$HOME/Library/Application Support/Manufacturing Work Instructions/data` when no production data requires manual migration. |
| `MWI_LOG_DIR` | Optional | Persistent operational log directory used by supporting scripts; defaults beneath `MWI_DATA_DIR`. |
| `SESSION_SECRET` | Required, secret | Leave blank for first-time macOS setup to generate 64 random bytes as hexadecimal. Existing nonblank values are preserved; rotation invalidates sessions. |
| `OWNER_EMAIL` | Required | Protected owner account email, normalized by the application. It is also an implicit Cloudflare administrator override after JWT verification. |
| `TECHNICIAN_INACTIVITY_MINUTES` | Optional | Positive integer; defaults to `15`. |
| `TIME_DATA_RETENTION_DAYS` | Optional | Positive integer; defaults to `90`. |

`NODE_ENV` is set explicitly by production commands rather than `.env`.

Production has one persistent environment file at `<MWI_INSTALL_ROOT>/.env`, mode `600`. Release directories link to it and release artifacts never include it. First-time setup accepts `.env`, `env`, `.env.txt`, or `env.txt` in the extracted root, rejects ambiguous alternates, normalizes CRLF/BOMs atomically, and parses values as dotenv data without shell execution. It atomically generates a private `SESSION_SECRET` only when the assignment is missing or blank. Setup reruns and updates never rotate an existing value.

When `MWI_ENV_FILE` is supplied, that exact file is authoritative and the API does not load a release-local or repository `.env`. `npm run diagnose:auth-config -- --email=<candidate>` safely reports the selected file and Cloudflare/admin configuration presence without exposing secret values.

## Cloudflare Access

| Variable | Requirement | Purpose |
| --- | --- | --- |
| `CLOUDFLARE_ACCESS_ENABLED` | Required `true` in production | Enables Access JWT verification. |
| `CLOUDFLARE_ACCESS_TEAM_DOMAIN` | Required in production | HTTPS Access team issuer/JWKS origin. |
| `CLOUDFLARE_ACCESS_AUD` | Required in production | Application Audience tag. |
| `CLOUDFLARE_ALLOWED_EMAIL_DOMAIN` | Optional | Restricts verified ordinary identities to one domain. |
| `MWI_ADMIN_EMAILS` | Optional | Comma-separated additional verified emails that resolve as administrator. A listed identity is provisioned once if needed by the DB-backed session architecture. |

Cloudflare supplies identity; application roles remain in SQLite.

## Google Drive/Docs

| Variable | Requirement | Purpose |
| --- | --- | --- |
| `GOOGLE_PROJECT_ID` | Required for Google actions | Google Cloud project ID. |
| `GOOGLE_CLIENT_ID` | Required for Google actions | OAuth web client ID. |
| `GOOGLE_CLIENT_SECRET` | Required for Google actions, secret | OAuth client secret. |
| `GOOGLE_REDIRECT_URI` | Required for Google actions | Exact registered callback: `<PUBLIC_BASE_URL>/api/auth/google/callback`. |

Google OAuth authorizes Drive/Docs access only.

## Browser build

| Variable | Requirement | Purpose |
| --- | --- | --- |
| `VITE_API_BASE_URL` | Optional | Use `/api` for the production same-origin build. |
| `VITE_GOOGLE_CLIENT_ID` | Optional | Public OAuth client identifier where displayed. |

## Local/demo/test only

`APP_ENV`, `ALLOW_DEMO_SEED`, `DATABASE_URL`, `VITE_APP_ENV`, and `MWI_VITE_ENV_DIR` support guarded development and test tooling. Do not set them in production. The typed schema and `.env.example` are the authoritative supported-variable list.
