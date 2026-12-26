# Qualifying coding and independent review for V3

[Maintenance ticket #417](https://github.com/haideearus/cypress-realworld-app/issues/417)
covers a controlled exercise on [the amount filter, #418](https://github.com/haideearus/cypress-realworld-app/issues/418).
On the previous protected build, 731 integer values between 0 and 100,000
cents changed by one cent after a round trip through the slider. The
accessible label for 2,007 cents read $20.08. The repair must preserve
upward rounding of genuine fractions and must leave transfers untouched.

The previous independent review of #373 requested changes. Its recorded
coding and review attempts stay charged. The regular queue skips the spent
manual trial and the separate exercise. Neither issue gains a fresh budget
by being relabeled.

## Recovery after a held attempt

The first exercise on [#418](https://github.com/haideearus/cypress-realworld-app/issues/418)
ended with [a held checkpoint](https://github.com/haideearus/cypress-realworld-app/actions/runs/51971443582).
The observer authenticated one session and its usage. It did not receive
a publishable patch or a restored test. The original hold did not identify
which condition prevented restoration. Never present it as a successful
recovery. The first grant and its 21,780 micro-USD of API-equivalent usage
stay charged. This meter limits usage of included Claude Pro. Paid usage
must stay off.

The SDK can take more than the old one second to stop. Its iterator may also
finish while the CLI is still running. In addition to the SDK shutdown, the
controller now checks the actual CLI close event, within at most 7.5 seconds
of remaining work time. A stop request, unknown exit or late process cannot
authorize a second session. On a new hold, the observer can retain a short
reason for failure without printing model text, a file, or an exception.

1. Review the `recover` setup on the original protected
   [#420 squash](https://github.com/haideearus/cypress-realworld-app/commit/a460dbf29ca56b45b6a8225b161781431041a36d).
   Both checks must see the settled permit and the same released hold.
   Its protected main job measures the new controller without inference.
2. On that exact tested main, use `preparePermit` with `recovery: true`
   and the current private cost authorization. Append its returned record in
   `recover-permit`. Keep the old record. The original issue must remain
   open with exactly `factory-ready`. The updated record must be independently
   reviewed, protected, merged and tested before any launch.
3. With the new permit on green protected main, select ticket 418 only.
   Leave automation, ordinary pickup, merging, event pickup and discovery off.
   Keep the deployment hold, one ticket, the stop switch and both checks.
   Pass the same trusted API and store, exact main head and private policy
   environment to `qualification-recovery.cjs` → `prepareRecovery`. Commit
   its opaque proof once through `store.recordQualificationRecovery`.
   Confirm the same four original grants and original budget before arming.
   Only the head and the held status and reason change. A second attempt
   to consume this proof is invalid.
4. Proceed with the scoped exercise below, starting at coding. The failed
   runner left no authenticated files to reuse. The new grant has **1,178,220**
   micro-USD available for coding, of which the first session can use at most
   **883,665**. A successful scanned restore subtracts that session's actual
   use. At least **300,000** remains reserved for a fresh independent review.
   Another failed checkpoint must hold. There is no automatic new permit.
5. The regular record still requires authentic observer receipts, the scanned
   restore, a provider reset window, independent approval and the protected
   release checks. Its usage total includes the held attempt. Production stays
   behind manual approval throughout.

## Original protected maintenance changes

Each change requires a separate independent verdict on its exact head.
Use the normal checkout of that head and the owner bootstrap CLI in
`scripts/factory/owner-pr-bootstrap-cli.cjs`. Each reservation binds
the pull number, full commit, App check ID, verify run ID and current
review run ID in that order. Inspect the waiting jobs before approval,
settle the originals, and check merge readiness on the same head. Keep
both required GitHub Actions checks and strict base protection enabled.

| Change | Evidence required | Result |
| --- | --- | --- |
| `qualification` | Settled predecessor and reviewed setup on the pinned base | The protected main job measures the controller and SDK with zero model calls. |
| `exercise-permit` | Settled green main with its measured report, unchanged #418 and current cost authorization | One appended version 3 record permits a bounded trial only. |
| `regular` | Successful trial, original worker and observer evidence, protected squash, settled release CI, and a genuine provider window | One appended version 2 record covers regular coding and review on that controller and SDK. |

Generate records through `preparePermit` and `prepareActivation` in
`scripts/factory/qualification-evidence.cjs` on a trusted host. Supply
the protected main SHA, ledger store and GitHub client. The permit also
needs the exact main run ID as a string and the private policy environment.
A missing result means stop. Keep the existing registry intact and append
only the returned record. Both PR gates reconstruct the candidate against
the sources. Restrict changes to `scripts/factory/runtime-capabilities.json`
on the two registry branches. A changed controller or SDK invalidates the
match. Keep credentials, private policy data and raw model output off the PR.

Reservation, both owner approvals, hosted review and the final merge check
each read the issue again. Leave it open, unchanged and unlabeled throughout
the permit PR. The hosted verify job has no issue permission. It still checks
the current green main run and the exact report. Regular activation also
requires the latest release attempt to be the original settled green run.

## Running the single exercise

1. Confirm current protected main, named manual production approval,
   no active stages, and zero extra spend. Verify the policy against
   the measured build. Explicitly select issue 418. Leave ordinary
   pickup, event pickup, discovery and automatic merging off. Use
   runner-time accounting, a concurrency limit of one, the deployment
   hold and a funded supervision window. Only enable the supervisor
   with the exact exercise selector and reviewed permit in place.
   The hosted scheduler skips numerical selectors. From the trusted operator
   host, check the permit head against protected main. Call
   `ensureStageTag(sponsor, head)` from `hosted-supervision-github.cjs` with
   the existing repository supervision App. Require the exact protected tag.
   Use `runSponsorTick` from `supervision-funding.cjs` with the same App,
   owner configuration reader, ledger, current window and private cost
   controls. Pass `expectedControllerSha: head`. Omit `manualPilotIssue`,
   which belongs to the spent #373 trial. Set `recoverOnly: true` to
   reconcile without requesting another window. If a tag or environment
   check fails, keep the selector scoped and investigate the hold.
2. Apply `factory-ready` only after verifying the issue text and source.
   Use the protected supervised path for triage and coding. The first
   session has one turn to write only the regression test. Its expected
   interruption is `error_max_turns`. A scanned test must survive
   restoration into clean scratch space byte for byte. One fresh session
   can change the conversion helper and write evidence. The test stays
   read-only. Source, owner, stop state, time, permissions and remaining
   allowance must still match. This demonstrates an interrupted session
   within one job. A lost runner alone provides no proof of restoration.
3. The ticket has 1,500,000 micro-USD of API-equivalent usage as a meter.
   The original coding grant had 1,200,000, including at most 900,000 for the
   first session. The recovery uses the lower figures above. Restoration
   subtracts actual reported usage. The
   independent reviewer gets the ticket remainder, at least 300,000.
   Retain every original grant, including failed attempts. Use included
   Pro only. Never fund extra usage or drive the provider to exhaustion.
4. Verify the actual patch and focused regression, CI result, independent
   read-only review and required review check on the same head. In disposable
   checkouts replay the unchanged regression alone against the protected
   pre-fix revision and the candidate. Keep the two SHAs, test digest,
   command and failed then passed results. A missing test or a broken test
   environment does not count as reproducing the cent error. For a
   passing candidate only, the separate scoped merge window allows the
   supervisor to claim the merge with automatic merging set to true.
   The window denies all model starts. Keep broad pickup off. Allow only
   the protected squash and account for its first main check. Restore
   paused controls and verify the resulting ledger and zero active slots.
   Production deployment always waits for the named human.
5. Check authenticated events from both coding sessions and the distinct
   review, reported usage, test digest, observed provider window, merged
   file contents and final main result. If the provider omits a usable
   reset signal, regular activation remains blocked even if the fix passes.
   Record the gap. Never invent a receipt, rerun a spent grant or replace
   independent review with a green workflow status.

## Evidence for a live demonstration

Keep the issue URL, initial failure, immutable head, original budget and
remaining allowance, observer receipt links, required checks and merge SHA.
Show the next ticket becoming eligible while production approval is still
pending. Log human decisions separately. A timed stop of all active agents
within 60 seconds needs its own demonstration. An isolated unit fixture or
a zero-inference report alone cannot prove a live stop or a completed repair.
