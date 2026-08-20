# Authentication and roles

## Production sign-in

Cloudflare Access is the only production sign-in method.

1. Cloudflare verifies the identity and sends a signed Access JWT.
2. The API verifies its signature, issuer, audience, lifetime, and email.
3. The API finds active MWI user records with that exact normalized email.
4. One matching account opens automatically. If the email has several active accounts, application sign-out displays only those accounts for selection.
5. The selected database role controls the UI and API permissions.

Users cannot select another email, an inactive account, or a client-supplied role. Cloudflare groups do not assign MWI roles. Unknown ordinary users are denied until an authorized manager creates the matching user record. `OWNER_EMAIL` and `MWI_ADMIN_EMAILS` can resolve verified, exact-match emails as administrators, but they never bypass JWT verification.

Production does not use technician or QC PIN sign-in. Google OAuth is also not an application sign-in method; an engineer connects it only to authorize Drive/Docs operations.

## Account switching

Application sign-out clears the selected MWI account but keeps the verified Cloudflare identity. The account selector then lists every active Users-list record with the same normalized email. Selecting a record establishes that record's exact role. Signing out again allows another eligible same-email account to be selected.

## Roles

- `technician`: views technician pages, acknowledgements, and the Production Dashboard; performs only owned technician work.
- `core_technician`: technician execution plus core-team visibility.
- `qc`: views technician, Production, and QC pages; only an exact QC account may claim, time, and decide QC/IPQC work.
- `production_manager`: views and manages production jobs, assignments, priorities, teams, and messages; does not execute technician or QC work.
- `engineer`: manages MWIs, QC documents, acknowledgements, publications, production, users, and reports; may view QC information but cannot impersonate a QC reviewer.
- `administrator`: engineering/administration access, including protected owner behavior.

Route authorization, technician ownership, QC claim ownership, and document authorization remain enforced after sign-in. Sessions are stored in SQLite. State-changing requests require CSRF protection, and production cookies are secure, HTTP-only, and SameSite=Lax.

For non-secret configuration diagnosis:

```bash
MWI_ENV_FILE="<MWI_INSTALL_ROOT>/.env" npm run diagnose:auth-config -- --email=<candidate>
```

See [Configuration](05-CONFIGURATION.md) for the required Access variables.
