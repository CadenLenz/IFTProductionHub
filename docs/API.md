# API Reference

Base URL: `http://127.0.0.1:3000/api`

Engineering write/report endpoints require an authenticated engineer or administrator session.

## Auth

- `GET /auth/google/status`
- `GET /auth/google/url`
- `GET /auth/google`
- `GET /auth/google/callback`
- `POST /auth/google/disconnect`

Google connection status and disconnect are scoped to the signed-in engineer or administrator session. Unauthenticated requests never expose another user's connected Google account.

## Instructions

`POST /instructions`

Creates a work instruction. Required body:

```json
{
  "assemblyNumber": "001-ABC",
  "name": "Pump Assembly",
  "googleDocUrl": "https://docs.google.com/document/d/GOOGLE_DOC_ID/edit"
}
```

- `GET /instructions`
- `GET /instructions/:id`
- `PATCH /instructions/:id`
- `DELETE /instructions/:id`
- `POST /instructions/upload-pdf?assemblyNumber=:assembly&name=:name&revision=:version&originalFilename=:file.pdf`
- `POST /instructions/:id/source`
- `POST /instructions/:id/publish`
- `GET /instructions/:id/versions`
- `POST /instructions/publish-all`
- `GET /instructions/:id/time-report`

`DELETE /instructions/:id` archives an instruction. It does not delete historical publication artifacts or free the assembly number for reuse.

## Technician

`GET /technician/resolve?assemblyNumber=001-ABC`

Resolves an assembly number to the latest published PDF metadata. Technician responses do not expose Google Document IDs or URLs.

`GET /technician/instructions/:assemblyNumber`

Stable direct route resolver for bookmarked or linked assembly navigation.

`GET /technician/instructions/:assemblyNumber/current-version`

Returns the current immutable MWI document version metadata. MWI versions do not use acknowledgement signing.

`POST /technician/timing`

Records idempotent page-level active viewing time for the exact publication viewed.

- `GET /technician/jobs/active`
- `GET /technician/jobs/resumable?instructionId=:id&assemblyNumber=:assembly`
- `POST /technician/jobs/start`
- `POST /technician/jobs/:id/resume`
- `POST /technician/jobs/:id/timing`
- `POST /technician/jobs/:id/heartbeat`
- `POST /technician/jobs/:id/pause`
- `POST /technician/jobs/:id/complete`

Jobs move through `active`, `paused`, `completed`, and `superseded`. Opening an instruction never starts or completes a job. Start, pause, resume, and complete are explicit technician actions. A technician may have at most two active jobs; attempts to start or resume a third return `409` with `code: "TWO_ACTIVE_JOB_LIMIT"`. Completion reports use server-side accumulated active seconds, and page timing is divided across the technician's currently active jobs.

## Publications

`GET /publications/:publicationId/pdf`

Returns `application/pdf` bytes for the requested immutable publication snapshot.

## Acknowledgement Documents

Acknowledgement documents are separate from Manufacturing Work Instructions. They do not have assembly numbers, do not create jobs, and do not appear in MWI timing reports.

- `GET /acknowledgement-documents/types`
- `POST /acknowledgement-documents/types`
- `GET /acknowledgement-documents`
- `POST /acknowledgement-documents`
- `POST /acknowledgement-documents/upload-pdf`
- `POST /acknowledgement-documents/:id/publish`
- `GET /acknowledgement-documents/:id/versions`
- `GET /acknowledgement-documents/:id/versions/:versionId/pdf`
- `GET /acknowledgement-documents/:id/versions/:versionId/signatures`
- `GET /acknowledgement-documents/:id/versions/:versionId/signatures.zip`
- `GET /acknowledgement-documents/:id/versions/:versionId/signatures/:signatureId/pdf`

Technician acknowledgement endpoints:

- `GET /acknowledgement-documents/technician/unsigned`
- `GET /acknowledgement-documents/technician/signed`
- `POST /acknowledgement-documents/:id/versions/:versionId/sign`

Signing uses the authenticated technician session, typed full name, and verified 4-digit PIN. The PIN and PIN hash are never stored in signature records or generated artifacts.

Google Sheets and Job Status endpoints are not part of this application. `/api/job-status` should return 404.
