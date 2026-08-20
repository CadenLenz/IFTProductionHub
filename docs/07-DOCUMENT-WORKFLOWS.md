# Document workflows

## MWI publications

Engineering creates an assembly/instruction from a Google Doc or uploaded PDF. Publishing validates the source, stores a private immutable PDF version, records its SHA-256 checksum, and preserves older versions. Production jobs retain the exact version used. Revision labels remain editable Engineering metadata; folder import does not infer revisions from filenames.

The Engineering **Import Folder** action scans a connected Google Drive folder without changing the database. Supported naming templates are `{assemblyNumber} - {name}`, `{assemblyNumber}_{name}`, `{name} - {assemblyNumber}`, and a custom literal template using those two placeholders. A custom template may repeat `{ignore}` to consume filename segments without storing or matching them. Review identifies new assemblies, existing assemblies, skips, naming errors, and duplicate-number conflicts. Only explicit confirmation creates or publishes records through the normal publication services.

## QC/IPQC documents

Each assembly has one active QC document. The assembly's `requiresIpqc` flag determines whether that same document is used first for IPQC and then for final QC, or only for final QC. Toggling the flag does not replace the document or its versions. QC documents use the same private, immutable, checksummed publication model.

Folder upload uses:

```text
ASSEMBLY NUMBER - DOCUMENT NAME.pdf
```

Example: `IF-1000-204 - Motor Installation Inspection.pdf`.

The assembly number and document name are parsed from the filename, and the assembly number must exactly match an existing assembly. Invalid, malformed, unmatched, or duplicate-assembly files are skipped and reported. Custom naming templates also support repeated `{ignore}` placeholders. Google Drive folder links and local folder uploads follow the same review-before-import flow.

## Acknowledgements and storage

Engineering uploads an acknowledgement PDF and can assign it to all technicians, selected technicians, one or more teams, or a combination of team members and individually selected users. Team selection fills the recipient list; individual selections can then be added or removed before upload. Each assignment retains the exact document version, user, status, and timestamp.

A technician opens an assigned acknowledgement from the Technician Dashboard and confirms it only after reading the document. The authenticated Cloudflare-backed MWI account identifies who acknowledged it; confirmation does not ask for or verify a login PIN. Historical signed artifacts from the earlier signing workflow remain readable through authorized routes.

All PDFs are delivered through authenticated API routes. Upload/export validation, size limits, path containment, checksums, and private storage apply to every workflow. Back up SQLite and artifacts together.
