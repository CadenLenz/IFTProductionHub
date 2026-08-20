# System overview

MWI provides one authenticated workspace for Engineering documents, production execution, QC/IPQC review, acknowledgements, and labor analytics.

The React/Vite client calls an Express API under `/api`. Express persists application data and sessions in SQLite and stores controlled PDF artifacts beneath `MWI_DATA_DIR`. Production serves the built client and API from one origin behind Cloudflare Tunnel and Access.

Cloudflare Access verifies identity. The API verifies the Access JWT, normalizes its email, and resolves an active MWI account with that exact email. When several active records share the email, the user can choose among only those records after application sign-out. Production does not use PIN sign-in. Google OAuth is separate and grants Drive/Docs read access for document workflows.

Key invariants:

- Published PDF versions are immutable and checksummed.
- Production and QC actions require the correct role and current owner.
- Technician and QC labor counts only active timing intervals.
- Jobs retain the document versions used during execution.
- SQLite and stored artifacts form one backup/restore set.
- Persistent data remains outside replaceable release code.

See [architecture](02-ARCHITECTURE.md), [document workflows](07-DOCUMENT-WORKFLOWS.md), and [production workflow](08-PRODUCTION-JOB-WORKFLOW.md).
