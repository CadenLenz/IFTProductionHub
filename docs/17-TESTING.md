# Testing

Primary checks:

```bash
npm run typecheck
npm test
npm run build
```

`npm run validate` runs those three gates. Focused workspace checks are `npm test --workspace @mwi/api` and `npm test --workspace @mwi/web`. Documentation is checked with `node scripts/verify-docs.mjs`.

`npm run test:release-package` creates representative ignored runtime files in controlled test locations, packages the safe Git-tracked snapshot, verifies required static assets and the placeholder-only `.env`, enumerates every ZIP entry, asserts zero forbidden entries, and cleans its temporary files. API document/database/signature/upload/backup tests use operating-system temporary directories rather than repository storage.

Do not run demo reset, load, endurance, or restore commands against production data.
