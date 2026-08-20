# API reference

The browser uses the same-origin `/api` base path. Production requests first pass Cloudflare Access verification and then application session, role, ownership, and CSRF checks. PDF routes return private, non-cacheable content.

## Application session

- `GET /auth/session` — current session, CSRF token, verified identity state, and eligible same-email accounts.
- `GET /auth/me` — current MWI account.
- `POST /auth/logout` — clears the selected MWI account while preserving verified Cloudflare identity for account selection.
- `POST /auth/select-account` — selects an active account belonging to the verified email.

Production does not use PIN sign-in. Google endpoints below authorize Drive/Docs access only:

- `GET /auth/google/status`
- `GET /auth/google/url`
- `GET /auth/google`
- `GET /auth/google/callback`
- `POST /auth/google/disconnect`

## Work instructions

- `GET /instructions`
- `POST /instructions`
- `POST /instructions/upload-pdf`
- `GET /instructions/:id`
- `PATCH /instructions/:id`
- `PATCH /instructions/:id/ipqc`
- `PATCH /instructions/:id/revision`
- `DELETE /instructions/:id`
- `POST /instructions/:id/source`
- `POST /instructions/:id/publish`
- `GET /instructions/:id/versions`
- `GET /instructions/:id/versions/:versionId/pdf`
- `GET /instructions/:id/current-publication`
- `POST /instructions/publish-all`

Archiving does not delete historical publications or release the assembly number. Authorized permanent deletion uses the deletion journal and removes the complete controlled graph.

Technician/search routes:

- `GET /technician/resolve?assemblyNumber=:assembly`
- `GET /technician/instructions/search?search=:query`
- `GET /technician/instructions/:assemblyNumber`
- `GET /technician/instructions/:assemblyNumber/current-version`

Search matches assembly number, assembly name, and work-order number, then deduplicates by underlying instruction identity rather than returning production-job history rows.

## Production jobs

- `GET /production/jobs`
- `GET /production/jobs/:id/context`
- `GET /production/jobs/:id/pdf`
- `POST /production/jobs`
- `PATCH /production/jobs/:id/assign`
- `POST /production/jobs/:id/start`
- `POST /production/jobs/:id/pause`
- `POST /production/jobs/:id/resume`
- `POST /production/jobs/:id/submit-qc`
- `DELETE /production/jobs/:id`
- `GET /production/messages`
- `POST /production/messages`

Technician execution is owner-bound. Start/resume/pause/submission operations validate state transactionally.

## QC and IPQC

- `GET /qc/jobs`
- `POST /qc/jobs/:id/claim`
- `POST /qc/jobs/review-next`
- `POST /qc/jobs/:id/pause`
- `POST /qc/jobs/:id/resume`
- `POST /qc/jobs/:id/stop`
- `POST /qc/jobs/:id/review`
- `GET /qc/documents`
- `POST /qc/documents`
- `POST /qc/documents/upload-pdf`
- `POST /qc/documents/bulk-preview`
- `POST /qc/documents/bulk-upload-pdf`
- `POST /qc/documents/:id/publish`
- `POST /qc/documents/:id/upload-pdf`
- `GET /qc/documents/:id/versions`
- `GET /qc/documents/:id/pdf`
- `GET /qc/documents/:id/versions/:versionId/pdf`

One QC document belongs to each assembly. `requiresIpqc` controls whether that same versioned document is used for IPQC before final QC; no separate IPQC document record exists. QC claim and Review Next Job are atomic.

## Acknowledgements

Engineering routes include:

- `GET /acknowledgement-documents/technicians`
- `GET /acknowledgement-documents`
- `POST /acknowledgement-documents/upload-pdf`
- `GET /acknowledgement-documents/:id`
- `GET /acknowledgement-documents/:id/pdf`
- `DELETE /acknowledgement-documents/:id`

Technician routes include:

- `GET /acknowledgement-documents/technician`
- `GET /acknowledgement-documents/technician/assignments/:assignmentId/pdf`
- `POST /acknowledgement-documents/technician/assignments/:assignmentId/viewed`
- `POST /acknowledgement-documents/technician/assignments/:assignmentId/acknowledged`
- `POST /acknowledgement-documents/technician/assignments/:assignmentId/sign`
- `GET /acknowledgement-documents/technician/assignments/:assignmentId/signed-pdf`

The current Technician Dashboard uses the `acknowledged` endpoint after the assigned user reads the document. The `sign` and `signed-pdf` routes preserve the controlled typed-name PDF workflow and its historical artifacts. The authenticated assigned technician is authoritative; no PIN is submitted or verified. A repeated sign attempt returns a conflict and does not create a second artifact.

Google Sheets and `/api/job-status` are not part of this application.
