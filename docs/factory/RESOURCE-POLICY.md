# Factory lifecycle runner quota

A run covers the full accepted ticket or action. Charge every attributable job that
started, including cancelled jobs, reruns, parallel CI, independent review and
cleanup. When jobs overlap, add their individual elapsed times. Issue edits,
provider resets and midnight do not renew an existing lifecycle's balance.

## Reservation and settlement

1. A new root selects and persists the digest and limits of a protected, installed
   profile. Without a profile, admission holds. Existing legacy or migrated roots
   keep their existing accounting until the approved cutover and reconciliation.
2. Before heavy work, reserve the sum of each expected job's GitHub timeout and its
   finite cleanup allowance. Keep the independent review reserve available for
   review. A retry needs a new grant from this same lifecycle. The supervision
   profile only admits controller triage.
3. Bind the grant to the exact workflow, pinned workflow source, head, request,
   platform run and attempt. Binding supports later reconciliation. Starting work
   separately requires a fresh protected check for the current head, stop state,
   current grant, unique run attribution and financial controls.
4. Settle once using the complete terminal job roster and verified intervals. Add
   started failures and cancellations to the usage. A missing, inconsistent or
   ambiguous interval retains the reservation. A verified job overrun holds new
   work on the root and preserves its evidence.
5. Record tokens separately for model-producing jobs. The journal records only
   SDK-reported observations and flags missing coverage. Valid stage output can
   complete with incomplete token coverage. Terminal timing and late token
   observation replays have separate identities.

The early SDK watchdog leaves its configured cleanup window. GitHub job-level
timeouts and the measured platform cancellation tail also need to fit the
protected bounds. A local SDK abort cannot measure when an already submitted
provider request actually stops.

## Native CI evidence

The read-only reader requests a specific GitHub run attempt and that attempt's
jobs. It checks the native event, fixed workflow, same repository, actors, head
and target PR or main branch against protected provenance. GitHub can return a
newer PR head in an association on a historical run. Use the run and job
execution SHAs for accounting. The protected binder must attest the original PR
association and workflow source and reserve against a single lifecycle before
admission. The evidence reader only produces accounting evidence.

## Selecting a live profile

Collect complete successful and unsuccessful lifecycle histories, identify
missing jobs and usage, and verify explicit timeout and cancellation bounds for
the selected workflow revisions. Include capacity proof for current standard,
public GitHub runners and current zero-spend controls. The calibration report
describes sample coverage and its digest. Production selection requires an
independently verified protected registry change. The registry currently contains
no profiles.
