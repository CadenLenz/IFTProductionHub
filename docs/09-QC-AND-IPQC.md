# QC and IPQC

`IPQC` is an in-process checkpoint: a pass returns the job to `PAUSED`, changes the next submitted review type to final `QC`, and requires the same technician to resume. `QC` is final review: only a final-QC pass moves the job to `COMPLETE` and counts it once as completed. Either review can fail to `QC_FAILED` with a mandatory reason and exactly one rework-count increment.

When a technician submits, the API resolves the QC document by instruction/assembly and review type and stores the exact current version ID, URL, and metadata on the job. A later QC publication does not change an already submitted review. Missing required documentation is an actionable workflow error, not permission to substitute an arbitrary version.

Only an exact `qc` account can claim or decide a review. Claim is atomic. The claiming reviewer alone may pass/fail it. Engineers and administrators can view relevant pages/manage documents but cannot impersonate the QC owner. IPQC/final-QC submission stops technician timing; pass and fail decisions never restart it. After an IPQC pass or either failure, only an explicit resume by the same technician starts another correction/work interval on the same job. Historical review records preserve stage, reviewer, decision, reason, and timestamp.

QC timing uses start, pause, resume, and stop controls. **Review Next Job** first reopens the reviewer's claimed or paused job. Otherwise it atomically claims the next unclaimed job in queue order and opens that job's PDF, preventing two reviewers from claiming the same work.

The Time Dashboard assembly **View More** detail counts historical IPQC/final-QC decision events for the active filters and shows Total Passes, Total Fails, Pass / Fail Ratio, and Pass Rate. These review-event totals are intentionally distinct from unique completed-job counts.

Production dashboards show awaiting and claimed review status to authorized roles. Final completion removes the job from active execution queues while retaining history. See [Production job workflow](08-PRODUCTION-JOB-WORKFLOW.md).
