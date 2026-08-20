# Release process

Use semantic version tags. The tag must match the root `package.json` version.

1. Install and validate from the repository root:

   ```bash
   npm ci
   npm run validate
   node scripts/verify-docs.mjs
   npm audit --audit-level=high
   npm audit --omit=dev --audit-level=high
   ```

2. Update the root, API, web, and lockfile versions together.

3. Commit and push `main`.

4. Create and push an annotated matching tag:

   ```bash
   git tag -a vX.Y.Z -m "MWI vX.Y.Z"
   git push origin main
   git push origin vX.Y.Z
   ```

5. Wait for the GitHub Release workflow to succeed.

6. Verify the release contains:

   - `mwi-vX.Y.Z.zip`
   - `SHA256SUMS.txt`

The ZIP contains the application and a placeholder-only `.env`. It excludes the developer's `.env`, databases, PDFs, uploads, logs, backups, tokens, and other runtime data. See [production deployment](04-PRODUCTION-DEPLOYMENT.md) for installation and updates.
