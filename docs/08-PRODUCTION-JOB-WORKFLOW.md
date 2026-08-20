# Production job workflow

The stored states are `AVAILABLE`, `ASSIGNED`, `IN_PROGRESS`, `PAUSED`, `AWAITING_QC`, `QC_FAILED`, `COMPLETE`, `CANCELLED`, and `ARCHIVED`. UI labels such as “Picked,” “IPQC,” “QC,” and “Returned to Production” are views of ownership plus these states, not additional enum values.

| From | Action / actor | To | Ownership and timing |
| --- | --- | --- | --- |
| create | Production manager, engineer, admin | `AVAILABLE` or `ASSIGNED` | Assignment is optional; no interval |
| `AVAILABLE`/`ASSIGNED` | Start / exact technician or core technician | `IN_PROGRESS` | Atomic SQLite claim; executor fixed; interval opens |
| `IN_PROGRESS` | Pause / same executor | `PAUSED` | Interval closes with pause reason |
| `PAUSED`/`QC_FAILED` | Resume / same executor | `IN_PROGRESS` | New interval opens; no ownership transfer |
| `IN_PROGRESS` | Submit for required review / same executor | `AWAITING_QC` | Server selects IPQC when `requiresIpqc` is true, otherwise QC; interval closes; executor retained; exact shared QC document version captured |
| `AWAITING_QC` | Claim / exact QC | `AWAITING_QC` | Atomic reviewer ownership; no production interval |
| `AWAITING_QC` IPQC | Pass / claiming QC | `PAUSED` | Review type advances to QC; technician must explicitly resume |
| `AWAITING_QC` | Fail / claiming QC | `QC_FAILED` | Failure reason required; rework count increments; technician resumes |
| `AWAITING_QC` QC | Pass / claiming QC | `COMPLETE` | Completion timestamp set; removed from active work |
| active state | Archive endpoint / engineer or admin | `ARCHIVED` | Open timing closes; deletion-audit snapshot inserted; active views remove it |

Assignment may change only before work starts. A work-order number is normalized and cannot be linked to a different instruction. Start and QC claim use immediate transactions to prevent two actors winning a race. Production managers/engineering managers may create, assign, prioritize, and message, but they cannot impersonate technician or QC execution owners.

`CANCELLED` is part of the persisted model but the current primary UI emphasizes archive/removal; operators must use supported routes rather than direct SQL. Completed jobs remain historical records until an authorized archive operation.

Dashboard scopes include available, my work, awaiting QC, history, and broader authorized views. Timing stops at every QC/IPQC submission. IPQC pass never silently restarts production; the same technician resumes explicitly. See [QC](09-QC-AND-IPQC.md).
