# Database and migrations

SQLite is stored at `MWI_DATA_DIR/work_instructions.sqlite` in production. Development defaults beneath `apps/api/storage`; demo uses `.demo-data/demo.sqlite`. The application creates directories, configures SQLite, initializes schema, records named migrations in `schema_migrations`, recovers interrupted deletions, and verifies foreign keys/integrity in guarded workflows.

Major tables include users and audit events; SQLite application sessions; instructions, work orders, publications, documents/sources/versions, and published artifacts; QC documents/versions; acknowledgement documents/versions/assignments/signatures/artifacts; production jobs/messages/timing intervals/deletion audits; viewer job sessions/page timings/updates; Google OAuth tokens; and `deletion_operations`. Legacy tables remain to migrate or retain historical records.

Relationships snapshot names, versions, revisions, and checksums so history survives later user/document changes. Work-order numbers are normalized and constrained to their instruction. Foreign keys protect graph consistency; migration code may temporarily disable enforcement while rebuilding legacy tables, then re-enables it and runs checks.

## Safe migration procedure

1. Stop or quiesce writes as required by the release runbook.
2. Create a matched database-and-artifact backup first.
3. Test `npm run migrate` against an isolated copy and review the release’s `schema.ts` changes.
4. Run `npm run migrate` once on the target, then `npm run build` and `npm run check:production`.
5. Confirm `PRAGMA foreign_key_check` returns no rows and `PRAGMA integrity_check` returns `ok` through the supplied restore/migration validation or a read-only diagnostic copy.
6. Smoke test and monitor. Roll back with the matching pre-deployment backup, not destructive down-migration or hand-edited SQL.

Migrations are designed to be idempotent through `schema_migrations`, conditional columns/tables, and copy/rebuild logic. Idempotent does not mean reversible. Preserve legacy data until its migration and release evidence are accepted.

## Permanent MWI deletion journal

An authorized permanent delete collects the instruction graph and controlled PDF paths, rejects paths outside approved roots or symlinks, and inserts a `PENDING` operation. Files move on the same volume to `pending-deletes/<operation-id>` and are checksum-verified (`QUARANTINED`). A database transaction deletes the graph (`DB_DELETED`), then quarantine cleanup marks `CLEANUP_COMPLETE`. Failures are recorded as `FAILED`; startup recovery resumes supported incomplete states. Entities with incomplete operations are hidden from normal reads.

Never delete quarantine or journal rows manually. Preserve both during backup or recovery.
