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

## Native CI admission and evidence

Runner-time mode uses a lightweight read-only job to check the current ledger.
Only a matching allow decision for the exact run and attempt reaches the two
heavy jobs. The required verify job uses current-attempt markers from admission
and both heavy jobs. Workflow bytes, standard runner labels and declared job
timeouts are checked against a pinned blob. Legacy mode retains its existing
checks. Runner-time CI keeps failure output in job logs.

The protected controller binds a reserved route to the exact GitHub event, run
and attempt, then settles verified terminal intervals. It supports the event
listener and an owner-triggered exact-attempt repair. Full reruns need a separate
grant on the same lifecycle. A partial rerun cannot reuse earlier approval.
The reader treats skipped jobs as zero only when there is no runner, no step and
either absent timestamps or matching valid timestamps. GitHub can return a newer
PR head in a historical association. Settlement relies on the pinned run and
job execution SHAs.

A public isolated canary ran approved work, skipped denied or stale stubs
without runners, and reproduced the denial on a real partial rerun. Its
one-minute platform timeout reached terminal cancellation after 74 seconds.
The workload quota reserves the declared job timeout plus GitHub's documented
cancellation window and timestamp precision. Production runtime containment
still requires a watchdog and cleanup measurement with the actual execution
path.
[GitHub gate and timeout canary](https://github.com/haideearus/cypress-realworld-app/actions/runs/46311481345)
[GitHub cancellation behavior](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-cancellation)

## Selecting a live profile

Collect complete successful and unsuccessful lifecycle histories, identify
missing jobs and usage, and verify explicit timeout and cancellation bounds for
the selected workflow revisions. Include capacity proof for current standard,
public GitHub runners and current zero-spend controls. The calibration report
describes sample coverage and its digest. Production selection requires an
independently verified protected registry change. The registry currently contains
no profiles.

The mode stays inactive until the version 3 cutover. Ticket publication must
reserve before changing refs. Main push CI needs an allowance that survives the
GitHub squash operation before binding the actual returned main SHA. The stop
path, supervision allocation and default-branch event delivery still need
integration evidence.
