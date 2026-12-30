# Verify one repair at a time

[Maintenance #455](https://github.com/haideearus/cypress-realworld-app/issues/455)
covers the stalled handoffs after [release #447](https://github.com/haideearus/cypress-realworld-app/pull/447).
The runtime authority hashes the controller sources. The old role evidence stays in the registry
for audit. It cannot authorize changed controller bytes.

## Failure boundaries

- [#449](https://github.com/haideearus/cypress-realworld-app/issues/449) exhausted its coding allowance.
  A scheduled retry cannot consume the amount reserved for independent review. An unaffordable
  attempt yields to another funded repair. Preserve its balance and its history.
- On [#451](https://github.com/haideearus/cypress-realworld-app/issues/451), triage timing had
  settled before completion failed. Only replay the exact matching non-model timing for the
  bound completion retry. A second charge, changed job, or missing proof must hold.
- Give pending PR CI a position in the bounded scan ahead of old terminal results. The
  remaining slots still rotate. The scan does not authorize another run.
- For protected trial jobs, verify the run and its first attempt separately. Check the
  deployment metadata before excluding entries that predate the run. A tie still counts.
  Never truncate an ambiguous list of possible matches. Retain the 12-status limit.
- On [#453](https://github.com/haideearus/cypress-realworld-app/pull/453) and
  [#454](https://github.com/haideearus/cypress-realworld-app/pull/454) a funding reservation
  coincided with the final gate. Discard the first reading and verify all evidence once more
  only for a matching signed funding commit with unchanged state. Reject a second change.
  Earlier failed checks remain failures. No passing verdict alone grants a merge.

## Protected installation

1. Settle current workers first. Pause automatic pickup and merging. Leave one slot, required
   CI, independent review, a human production decision and zero additional spend in place.
   Check the protected parent `7e671cd403d6561b32b310fe530fbfbc4feba350` and the original
   [main verification](https://github.com/haideearus/cypress-realworld-app/actions/runs/52271761812).
   Keep [#457](https://github.com/haideearus/cypress-realworld-app/issues/457) open and unlabeled.
2. Check the original [failed CI](https://github.com/haideearus/cypress-realworld-app/actions/runs/52436138720)
   and the [cancelled waiting job](https://github.com/haideearus/cypress-realworld-app/actions/runs/52436821679).
   The failed pair captured different settings. The old reservation is read-only and accounts
   for 72,999 ms. Only its exact settlement opens one replacement slot on the same PR.
   Pause all three controls **before** queuing either replacement job. Set ordinary pickup,
   automation and merging explicitly to false. Keep the controls unchanged until both checks
   finish. For this upgrade and both registry steps, both jobs must be newer than every mode
   variable. A timestamp tie, missing timestamp or an old queue entry blocks reservation.
   Use the reviewed `continuous-setup` operation for PR #456 on
   `codex/455-verify-run-deployments`. Use the separate Bootstrap Review App verdict on that
   commit, both protected checks and a protected merge. The owner-main job must produce a
   fresh report on the merged controller with zero model calls.
3. On that exact main commit, use `qualification-evidence.cjs` and
   `balance.preparePermit` with its measured run, original ticket, current policy and ledger.
   Append just that record on `codex/455-bind-balance-exercise`. Use `balance-permit`,
   independent review, both checks, protected merge and main CI. Do not copy a previous
   worker's permit. Stop if model roles are already active for this controller.
4. Use only #457 as the selected pilot under the [single-exercise controls](V3-QUALIFICATION.md#restore-regular-pickup-after-433).
   Scope the regression to `src/utils/__tests__/exactBalance.test.ts` and the correction to
   `src/utils/transactionUtils.ts`. Preserve the test through the single-turn interruption.
   Share the original 1,500,000 units across sessions, including at most 900,000 for the first
   session and 1,200,000 for all coding. Independently replay the exact, short and surplus
   demo balances before and after the change. Verify the separate review, both required checks,
   protected merge and main CI. The merge-only window cannot start coding or review.
5. Pause again and clear the selector. On the landed release ask `balance.prepareActivation`
   to reconstruct both observers, usage, checkpoint, patch, checks, merge and main CI.
   Append only the resulting record on `codex/455-install-regular-evidence`. Use
   `continuous-install` with fresh independent review and both checks. Verify the installed
   roles and the zero-spend controls after main CI. The owner approves Render manually.

## Recovery after the failed push of #458

The two protected checks on #458 passed. Its push to `main` then failed the browser
suite in [run 52448660691](https://github.com/haideearus/cypress-realworld-app/actions/runs/52448660691).
Cypress observed page two before the feed actor had applied it. Wait for the actor to
report success on the same page and total page count. Send the final request once,
outside the retrying assertion. Keep the network and last-page checks.

The original measurement remains in the registry. Do not retry the failed push or
start #457 on that release. The following sequence replaces steps 1 to 5 above for
this incident. Each maintenance PR requires a separate independent review, a fresh
reservation with pickup paused, both required checks, and successful CI on its squash.

1. Use `pagination-setup` on `codex/459-synchronize-feed-pagination` only for #460 on
   `78ae1082`. Authenticate the original PR checks, failure, approval and ledger.
   A failed check can identify the incident but cannot provide a successful CI receipt.
2. On the new green main commit use `pagination.preparePermit` with that push's
   model-free SDK report and verified zero-spend controls. Preserve all 22 earlier
   records. Append the new scoped permit using `pagination-permit` on
   `codex/459-bind-balance-measurement`. Refuse any earlier admission of #457.
3. Only after the permit's own green main CI, perform the original #457 exercise
   in step 4 with the same ticket, scope, stop controls and single shared allowance.
   The earlier permit was never spent and cannot authorize the new controller.
4. After the protected bot merge and green main CI, pause and clear the selector.
   Use `pagination.prepareActivation` and `pagination-install` on
   `codex/459-install-verified-roles` to append the independently verified result.
   Recheck both installed roles and obtain the owner's manual Render approval.

## Recovery after an incomplete independent review

The reviews of [#450](https://github.com/haideearus/cypress-realworld-app/actions/runs/52304859741)
and [#462](https://github.com/haideearus/cypress-realworld-app/actions/runs/52473165098)
each recorded eight partial usage observations. Neither run saved a final receipt or a
verdict. The old diagnostic cannot distinguish a dropped stream from rejected evidence.
Both original reservations stay charged. No prior attempt becomes a pass.

The ordinary reviewer receives the exact head, rules, schema and read-only evidence.
It gets one turn, no tools and no [SDK structured-output retries](https://code.claude.com/docs/en/agent-sdk/structured-outputs).
Only the successful terminal event can supply the JSON. Ambiguous or duplicated fields,
missing accounting, an invalid head, a failed scan and conflicting findings all block
publication. A credential-free observer still validates the independent verdict against
the measured CI job. Dependency reviews retain their existing reader tools.

When the log reports `USAGE_INCOMPLETE`, read the fixed runtime category. `NO_TERMINAL`
means that the stream ended. `STREAM_ERROR` indicates an error reading the stream.
`SNAPSHOT_REJECTED` and `FINAL_REJECTED` flag invalid usage records. `FINAL_INCOMPLETE`
means required totals or the estimate are missing. `SETUP`, `RECEIPT_WRITE` and
`OUTPUT_CHECK` identify failures in other parts of the runtime. Never infer a provider
reset or issue a refund from one of these categories.

The [first setup CI](https://github.com/haideearus/cypress-realworld-app/actions/runs/52482805690/job/162361363180)
passed application checks on `6991b41c` but skipped **Run protected model-free SDK
qualification**. The parent of #465 was missing from the workflow condition.
That release stays recorded as unmeasured. It cannot grant an exercise.

1. Keep pickup and merging paused before queueing. Use `terminal-measurement` on
   `codex/463-measure-verified-review` for #466 based on `6991b41c`. Check the
   original receipt for #465, the unchanged hold on #457 and the absence of an
   admission for #464. Only a verified first attempt on the protected main
   branch can request the measurement. The gate derives the request from the
   same parent, PR number and workflow bytes used for the permit. CI checks the
   requested parent and the outcome before application tests. Inspect the
   completed SDK step and the report with zero model calls. Stop on any mismatch.
2. On `codex/463-bind-calendar-measurement`, use `terminal.preparePermit` and
   `terminal-permit`. Preserve the 23 registry entries and append only the signed,
   measured scope for the untouched calendar regression [#464](https://github.com/haideearus/cypress-realworld-app/issues/464).
   Both registry changes require their own review and both protected checks.
3. After the permit lands with successful main CI, select only #464. Prove a one-turn
   interruption, a byte-identical read-only test in the resumed session, and use of
   just the remaining budget. Compare the same tests on both revisions. Check the
   independent review, required gate, protected merge and landing CI. Stop on missing
   evidence. Clear the selector and pause pickup once the exercise settles.
4. Only after those checks can `terminal.prepareActivation` and `terminal-install`
   on `codex/463-install-verified-roles` install regular roles. Wait for successful
   release CI and the owner's manual Render approval. Confirm the live version before
   resuming regular pickup. This qualification is a supervised exercise.

## Weekly pickup allowance and review handoff

The [December queue meter](https://github.com/haideearus/cypress-realworld-app/blob/2cc04fa5f1d420a66e310a98f9bde1de3c2c93c8/supervision-funding/2026-12-28/meter.json)
charged 3,036,949 ms across 51 jobs. After [#480](https://github.com/haideearus/cypress-realworld-app/pull/480)
merged, 569,045 ms remained. The next check needed to reserve 600,999 ms. The
worker correctly kept [#481](https://github.com/haideearus/cypress-realworld-app/issues/481)
in the queue even though no ticket was active and no model was involved.

Each eligible job reserves its five-minute timeout and a cleanup margin of 300,999 ms.
Settlement charges measured time and releases the unused part. Empty windows need
no allocation. The [calibration](supervision-calibration.json) records the inputs to
the new 21,635,964 ms weekly ceiling. That funds 36 jobs at the maximum reservation.
At the observed 95th percentile of 79,999 ms, a fresh week has room to start 263 such
jobs while retaining the full reservation before each one. Actual capacity depends on
duration. This is a finite allowance for model-free queue checks. Per-ticket coding,
review and CI limits, the zero-spend requirement and the separate deployment gate
remain in force.

A change within a week needs both pinned policy identities, the same issuer, job
and workflow, no overrun, no open commitments, no pending entries for the week and
no earlier amendment. The first successful reservation writes the old balance and
ledger reference to `supervision-funding/<week>/allowance.json` in the same commit
as the updated meter, pending index and window. Existing charges stay in full.
A concurrent change invalidates the write. A prior worker cannot downgrade the
meter. Only a verified missing record means a new balance can be created.

On `RUN_RESOURCES_EXHAUSTED`, compare `availableMs`, `requiredMs`, `committedMs`
and `nextWeek` in the host log. An outstanding reservation can settle earlier.
The new week starts at the first configured window on Monday in Europe/Bucharest.
Availability still depends on the stop state, working credentials, current zero-cost
authorization and successful protected CI. Never clear a meter to force progress.

For a queued ordinary merge, the host checks the reserved review for that exact
head before spending a new job. It can settle one completed check and reread the
queue once. Pending or ambiguous evidence returns `WAITING_FOR_REVIEW_GATE`.
A confirmed negative result lets the existing selector yield that ticket. A pass
still needs the independent verdict, matching CI and protected merge. Historical
checks keep their usual rotation in funded runs.

### Protected installation for #482

1. Preserve the [#478](https://github.com/haideearus/cypress-realworld-app/issues/478)
   ticket, #480 merge and first landing CI receipts. Pause regular pickup and
   merging **before pushing the candidate commit**. Check that the creation
   times of both waiting runs are strictly later than the last switch change.
   Leave older runs unapproved, including any created in the same second.
   Use `weekly-setup` on `codex/482-sustain-weekly-pickup` at base `b398c4b4`.
   Require independent review on the final commit, both protected checks and
   successful main CI with an authenticated model-free SDK measurement.
2. Use `weekly.preparePermit` and `weekly-permit` on
   `codex/482-bind-pickup-measurement`. Verify every existing registry entry
   and append only the scope for the untouched, unlabeled amount filter
   [#483](https://github.com/haideearus/cypress-realworld-app/issues/483).
3. After that protected landing, select just #483. Verify its one-turn interruption,
   identical restored test, remaining balance, failing-before and passing-after
   regression, independent review, protected merge and landing CI. Pause and
   clear the selector. This supervised qualification is separate from ordinary work.
4. Use `weekly.prepareActivation` and `weekly-install` on
   `codex/482-install-pickup-roles`. Require review and both protected checks on
   each registry change. Check main CI, await the owner's manual Render approval
   and confirm the live revision before restoring one-ticket automatic pickup.
   Stop on stale measurements, a changed parent or mismatched receipts.

## Evidence for regular pickup

Once the owner-approved release is live, verify two ordinary tickets with confirmed regressions.
Check that the bot selected and repaired each one, the checks passed on its current commit,
and the bot merged the first before admitting the second. Inspect every ledger revision for
overlap and preserve every debit. A manual approval, rerun or recovery of an individual
ticket invalidates the unattended demonstration. Record that assistance separately.
A merge can release the slot while its production deployment awaits the owner.

## Recovering the failed amount filter exercise

The first run for [#483](https://github.com/haideearus/cypress-realworld-app/issues/483)
submitted a test with the list of transactions in the first position. The function expects
the minimum and maximum first. TypeScript rejected nine calls and the actual image build
reported failing tests. [PR #486](https://github.com/haideearus/cypress-realworld-app/pull/486)
stays open on the original branch. The first verification failed and its waiting review
gate was cancelled before it used a runner.

The correction worker accepts a bounded JSON table of example inputs and expected results.
It validates types, multiplicity, inclusive endpoints, zero, reversed limits, numeric strings
and missing bounds before writing a typed Vitest file. It restores that file read-only for
the second session. It never evaluates model-supplied test source for this correction.

| Point | Required evidence |
|---|---|
| Before recovery | All six original grants settled, matching issue, original failed PR head, exact CI and cancelled review checks, no active worker |
| New permission | A fresh protected measurement of the controller and a separate append to the capability registry for #483 only |
| Requeue | Paused pickup, the original issue selected, current main CI, a single-use proof from `prepareBoundsCorrection` and the matching `recordQualificationRecovery` write |
| Publication | A new commit fast-forwards the existing PR branch. Its first parent is the tested main commit and its second parent is the original failed submission. |
| Completion | Fresh verification and independent review, required status checks, protected merge, landing CI, then authenticated installation evidence |

The original charge was 264,896 estimated usage units. The new coding allocation is at
most 935,104 units, leaving the 300,000 review reserve inside the original 1,500,000 cap.
The first turn receives at most 701,328 of those coding units. A failed, altered or
replayed authorization cannot reset this budget. The stop switch and production approval
still apply. An unsuccessful new attempt stays visible and cannot authorize another retry
through this path. This supervised exercise does not count toward the two unattended merges.

## Recover an accounting job that never acquired a runner

[Issue #492](https://github.com/haideearus/cypress-realworld-app/issues/492)
tracks a gap in [#481's first accounting run](https://github.com/haideearus/cypress-realworld-app/actions/runs/52749526638).
Triage had finished. The deployment showed a wait for the quota app, but the
run and job stayed queued and GitHub returned no pending deployment to approve.
After an operator cancelled this job, the existing worker settled its zero
usage and [completed accounting](https://github.com/haideearus/cypress-realworld-app/actions/runs/52766105665)
on a fresh grant without repeating triage.

The hosted worker checks for that exact disagreement during ordinary pickup.
It considers only the first model-free completion of the one active ticket.
The stage must be terminal and the run must still be bound to the same ticket,
grant, actor, immutable workflow and first attempt.

- Wait at least 30 minutes from the newest relevant timestamp. Match the single
  queued job to its GitHub Actions check and deployment. The verified status
  history must show waiting, then queued, then waiting.
- Require the expected quota rule, no approval or pending deployment, no
  runner, no steps and no earlier protection claim or delivery record. A real
  pending approval stays with the normal approval process.
- Recheck the evidence before claiming the action. Use the same exclusive
  ledger path as approval. A cancellation record cannot authorize a runner.
  Recheck the claim, provider evidence, stop and current attempt before the
  one ordinary cancellation request. The worker cannot force-cancel or rerun
  the stage through this path.
- `STALLED_COMPLETION_CANCEL_REQUESTED` means the request was sent. The next
  check must see real terminal evidence before it settles any usage. Only the
  existing resource policy can reserve another accounting grant. A cancelled
  run without a runner costs zero runner time. All previous attempts stay in
  the ledger, and the coding and review budget stays with the ticket.
- If the write or response is uncertain, inspect the run and its
  `trial-job-protection` record. `HOLD_STALLED_COMPLETION_RECOVERY` does
  not grant permission to delete the claim or replay a request. A later
  terminal result can still settle normally. An unresolved claim needs
  investigation.

This path cannot cancel coding, review, CI, deployment, a pilot, a qualification
or a second accounting attempt. Installing a changed controller still requires
fresh runtime evidence, independent review, both protected checks and named
approval for production.

## An approved accounting job can still have no runner

[The coding stage for #491](https://github.com/haideearus/cypress-realworld-app/actions/runs/52818354779)
passed. GitHub recorded the quota app's approval for the
[accounting job](https://github.com/haideearus/cypress-realworld-app/actions/runs/52823087259).
The worker could see a queued check, no steps and no runner. This is a separate
case from #481. A queued job alone never authorizes intervention.

- Apply the same restrictions on the original stage, first model-free job,
  protected environment, control switches and stop. Require an initial wait
  followed by a single queue event, and at least 90 minutes since the last
  signal. The 90 minutes are a factory threshold. GitHub can assign a runner
  later, and delay alone does not establish a provider outage.
- Require exactly one recorded approval from the quota app for this environment,
  no pending approval, a matching original claim and a matching record that the
  send began. A send marker without a matching approval is ambiguous.
- Preserve both records. Bind a new `-runner-wait-cancel.json` record to their
  digests and the exact job. Verify the decision again before the one ordinary
  cancellation request. No second request follows a lost response. If the
  runner starts during the request, use the actual terminal results for usage.
- The cancellation never finishes the stage or reserves another grant. Only
  the normal supervisor can settle the old job from a provider receipt, then
  request a bounded accounting retry under the ticket's existing allowance.

## Resume the first required review check after a worker interruption

The bot stored a claim for [the review check on PR #495](https://github.com/haideearus/cypress-realworld-app/actions/runs/52773567155).
GitHub still showed one pending environment, no runner, no approvals and no steps.
The original [claim](https://github.com/haideearus/cypress-realworld-app/commit/ec983457aa29bc587dbf2e9866c88dd010f6410c)
alone cannot tell us whether the worker sent the request.

For a new bot publication the worker saves the claim and a delivery record in
one ledger update. The delivery record is tied to the exact claim digest.

- A `pending` record allows another worker to recheck the same job. The worker
  checks the signed review, pull request, base, job, grant, quota rule, stop
  flag and budget again. Exactly one pending environment and an empty approval
  history are required.
- Before requesting a runner, the worker changes the delivery to `sending`
  with a unique ID and a conditional update. Only one worker can advance the
  same ledger reference. It checks the provider evidence again before sending.
- If a local check fails before the callback begins, only the matching claim
  and sending record can go back to `pending`. A timeout after sending, a
  previous claim without a delivery record or an uncertain ledger write stays
  held for investigation. Never delete or reset a claim to retry it.

This request can only start the first funded check. GitHub still runs the
required check and reports its own result. No new coding attempt, review,
approval of production or merge is part of this recovery.
