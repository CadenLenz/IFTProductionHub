# Time tracking

Two timing domains coexist:

1. `production_job_timing_intervals` records execution work. Start/resume opens an interval; pause, QC/IPQC submission, completion, archive, cancellation, and cleanup close it. These intervals are authoritative for production labor time.
2. Viewer/job-session and page-timing tables record active document viewing and page analytics. Heartbeats/activity updates allocate active viewing time, track current page, and identify stale sessions. These are analytical, not a replacement for production intervals.

Starting or claiming uses transactions/idempotent state validation so duplicate requests cannot open conflicting ownership. Resuming always creates a new interval. When a technician has concurrent active viewing/jobs, allocation logic avoids blindly double-counting elapsed time; reconciliation is covered by repository tests and the load harness.

QC/IPQC submission closes production timing while retaining technician ownership. QC waiting contributes zero technician production time, and neither a pass nor a failure reopens timing. The same technician must explicitly resume; each correction interval is added to the same job's earlier production intervals without resetting accumulated time. Only final-QC pass completes the job. Archiving closes any remaining open interval and preserves an audit snapshot.

`TECHNICIAN_INACTIVITY_MINUTES` defaults to 15. `TIME_DATA_RETENTION_DAYS` defaults to 90. Cleanup runs at startup and daily, removes expired timing/reporting data according to repository rules, and purges expired SQLite sessions. The manual `npm run cleanup:time` command is available for an authorized maintenance window.

Engineering reports aggregate completed jobs, active/abandoned viewing, page time, technician summaries, recent jobs, and filtered per-MWI historical QC/IPQC pass/fail decisions. “Insufficient data” flags must be respected. Investigate reconciliation differences using source records and a copy of the database—never repair production totals with ad hoc SQL.

Per-assembly detail uses the durable stable-ID route `/engineering/time/assemblies/<instruction-id>`. The URL retains the selected date scope, can be refreshed or opened directly, and independently loads timing plus historical QC/IPQC decisions. Loaded, loading, error/not-found, and no-analytics states are explicit. Browser Back and “Back to Time Dashboard” restore the dashboard filter URL.
