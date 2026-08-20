# Authentication and roles

## Production identity flow

Cloudflare Access authenticates the person. The API verifies the Access JWT signature, issuer, audience, lifetime, and verified email. It then resolves either a configured administrator override or an active MWI account by normalized email, establishes a fresh application session, and exposes the resulting role to the UI.

```text
Cloudflare Access -> verified JWT/email -> configured admin override OR active MWI user -> application session -> role-based UI
```

Cloudflare groups do not assign MWI roles. Unknown or inactive ordinary MWI accounts are denied. After JWT verification, `OWNER_EMAIL` and the optional comma-separated `MWI_ADMIN_EMAILS` are exact, case-insensitive administrator overrides. A configured administrator is provisioned once if no account exists; an existing same-email account is reactivated and resolved as `administrator` even if its stored role was stale. This authoritative override clears stale account-selection state but never bypasses Cloudflare JWT verification.

Signing out of the application keeps the verified Cloudflare identity and offers every active MWI user record with that exact normalized email. A deliberate selection uses that record's role until the next application sign-out; selecting another email, an inactive record, or a client-asserted role is rejected.

For local production diagnosis, run `MWI_ENV_FILE="<MWI_INSTALL_ROOT>/.env" npm run diagnose:auth-config -- --email=<candidate>`. The command reports the authoritative env path, non-secret configuration presence, normalized administrator count, and match result without printing tokens, cookies, session secrets, or configured email values.

Google OAuth is separate. It grants Drive/Docs API access for document workflows and is not the production application login. Production technician PIN login is not part of normal Access-authenticated use; legacy PIN/Google sign-in paths remain available only when Access is disabled for local development and tests.

## Roles

- `technician`: performs owned production work and views assigned documents.
- `core_technician`: technician behavior with core-team visibility.
- `qc`: claims and completes QC/IPQC review work.
- `production_manager`: creates, assigns, and monitors production jobs.
- `engineer`: manages instructions, QC documents, publications, and Engineering tools.
- `administrator`: highest application administration role.

Route authorization, technician ownership, and QC claim ownership remain enforced after sign-in. Sessions are stored in SQLite, state-changing requests require CSRF protection, and production cookies are secure, HTTP-only, and SameSite=Lax.

Required Access settings are documented in [configuration](05-CONFIGURATION.md).
