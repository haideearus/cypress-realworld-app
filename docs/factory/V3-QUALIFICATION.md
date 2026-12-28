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

## Recovering the failed check on [PR #425](https://github.com/haideearus/cypress-realworld-app/pull/425)

[The third coding attempt](https://github.com/haideearus/cypress-realworld-app/actions/runs/52019293500)
restored the submitted regression in a new session and published a fix.
The same regression failed before the patch and passed afterward. The
[required CI job](https://github.com/haideearus/cypress-realworld-app/actions/runs/52020444139/job/160843321759)
failed on the formatting of a TypeScript import. The
[review gate](https://github.com/haideearus/cypress-realworld-app/actions/runs/52020444179)
was cancelled before a runner started. This candidate has no passing review.
The original branch, history and eleven settled grants are retained.

The first [#426 CI run](https://github.com/haideearus/cypress-realworld-app/actions/runs/52029698073)
collected third-party tests installed under the runtime tools. The app suite
now excludes package directories at every depth. Its own tests and the
separate factory suites still run. The first reservation, failed CI and
cancelled gate remain under `publication-recovery-417`. The same
`publication` commands address one new pair under `publication-recheck-417`.
This requires the exact first settlement, a fresh commit on #426, the pinned
test configuration, independent review and both new checks.

1. Review the `publication` setup on the protected squash of #424. It
   checks the settled permit, failed publication and prior receipts. Let
   its protected main job measure the controller with zero model calls.
   Run `npm ci --prefix scripts/factory/runtime-tools --ignore-scripts --no-audit --fund=false`
   before the local factory tests. The formatter uses the app's locked
   Prettier 3.4.2 with built-in parsers, fixed options and no project plugins.
2. Use the `live-base` correction on the [#426 squash](https://github.com/haideearus/cypress-realworld-app/commit/822f68210f3e99df5395f8f4886d4ae1f9698ab6).
   Both previous reservations remain in the audit history. This revision
   requires both settlements and a fresh controller measurement. GitHub can
   retain the base SHA observed on the last push to #425. When that SHA is
   old, require the actual `refs/heads/main` reference and a direct chain of
   at most four single-parent commits back to the original tested base.
   Recheck before updating the bot branch. A change to main, a different
   parent chain or a changed PR blocks publication.
   The `ticket-order` correction follows [#427](https://github.com/haideearus/cypress-realworld-app/pull/427).
   Its [queue check](GITHUB-RENDER-SCHEDULER.md#one-active-ordinary-repair)
   keeps an ordinary PR in front until its checks settle. Verify the three
   earlier settlements, both required checks and the fresh measurement of
   this controller. Never reuse the report for the previous controller.
   With the factory paused, use `preparePermit` with `recovery: true`,
   `submission: true` and `formatted: true`. Only the `publication-permit`
   branch can append this measurement to the previous three scoped records.
   Both protected checks and fresh main CI must pass before recovery.
3. Run `prepareRecovery` and `recordQualificationRecovery` with the same
   scoped settings below. They check the original publishing bot, branch,
   open PR, CI failure and unused gate again before the ledger write.
   Another PR, changed source, new attempt or missing receipt blocks this
   path. Never reset a budget, edit the old submission or rerun the old job.
4. Only #418 can receive the next coding grant. Its earlier sessions
   consumed 21,780 + 21,746 + 111,135 = 154,661 micro-USD of equivalent
   usage. The 1,500,000 cap leaves 1,345,339 for the lifetime of the ticket.
   Reserve 300,000 for review, leaving at most 1,045,339 for coding and
   at most 784,005 for the first session. Use included Claude Pro only.
5. The submitted test is scanned, formatted and scanned again before its
   digest is sealed. The second session must restore it unchanged. The
   publisher checks the final files before and after formatting, then
   builds a tree from current tested main and those files only. A syntax or
   screening failure withholds the patch and keeps the usage receipts.
6. Only a fresh authenticated result may update #425. Its commit has tested
   main as first parent and the original `d6403337` as second parent.
   This keeps the old commit reachable without forcing the branch.
   Both new checks are reserved before the update. Verify fresh CI,
   independent review, protected squash and first main on this exact
   attempt. The earlier red check remains in history. Deployment still
   requires the named human's approval.

This is a single supervised recovery. The normal worker also screens and
formats supported TypeScript and JavaScript changes before publication.
The two-parent exception is exclusive to this exercise. A successful
repair alone cannot register regular coding and review.

## Historical exercise after two holds

[The second coding attempt](https://github.com/haideearus/cypress-realworld-app/actions/runs/51993481046)
ended with `restore-failed`. That tells us which stage failed. It does
not tell us whether the SDK produced an eligible file. We have no trusted
patch to reuse. [The observer's release](https://github.com/haideearus/cypress-realworld-app/blob/15e81d08763529db9c507e8f5701f36f029a3399/mutations/4426069ff444043273d76666e6a287a59dfb7a3093ac7323578002f78b9373a2.json)
and the accounting record preserve the second 21,746 micro-USD. The two
attempts together used 43,526 of the original 1,500,000 allowance. These
are usage estimates for the included plan. No paid overages are permitted.

1. Review the `durable` setup on [the protected #422 squash](https://github.com/haideearus/cypress-realworld-app/commit/b7109d44e4369f7ea7b036af89667c714fcba428).
   It checks the exact #422 receipt, both released holds and the intervening
   rebase. Protected main CI must measure the new controller without inference.
2. On that exact tested main, pass `recovery: true` and `submission: true`
   to `preparePermit` with the current private cost authorization. Append
   one record through the separate `durable-permit` PR with both prior
   permits intact. Require independent review, both protected checks,
   merge and passing main CI. Do not copy any private policy into Git.
3. Select only #418. Keep all other pickup, discovery and merging off.
   Call `prepareRecovery` on that main with the original issue, then
   `store.recordQualificationRecovery` once. The mutation changes only
   head, status and reason. Verify all seven grants and the unchanged cap.
4. Proceed at coding under the controls in [Running the single exercise](#running-the-single-exercise).
   The first one-turn session can only submit a test string to the
   controller. It has no shell, path parameter or file tool. The controller
   rejects missing, duplicate or invalid input. It consumes a submission
   only after the interrupt and shutdown, scans the fixed-path test,
   restores it in a fresh checkout, then checks the exact bytes and scans
   again. No second session starts if authority, budget or time changed.
5. The remaining code allowance is **1,156,474**. The first session can
   use at most **867,356**. A verified restore deducts the actual usage
   before continuing. Reserve at least **300,000** for independent review.
   A failed restore holds the ticket. A new hold requires fresh evidence.
6. If the accounting companion was interrupted, its later receiver must
   match the current reserved attempt and all earlier terminal receipts.
   A longer local operator read window applies only to that companion.
   It cannot extend the protected start, job or cost deadlines. The stop
   command still has 55 seconds total, including the ledger read.

### Reproducing the browser prerequisite

Before the image sees application code, [the installer](../../scripts/factory/discovery/browser-packages.cjs)
checks the pinned amd64 base package inventory and the [locked transaction](../../scripts/factory/discovery/browser-packages.lock.json).
Its 109 archive rows use the signed Debian Bookworm indexes for 25 December
2026. Each row gives the package, exact version, architecture, length,
SHA-256 and path. Both download sources must supply the same reviewed
bytes. APT receives local archives only. The build verifies every installed
version before continuing. To update the lock, resolve the eight direct
packages against the new signed indexes on the pinned base, record the
complete transaction and digest, verify the install and run browser CI.
Any change to this trusted controller requires a new measurement.

## Historical recovery after the first hold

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
   first session. Use the limits in the current exercise above. Restoration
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

## Restore regular pickup after #433

[PR #434](https://github.com/haideearus/cypress-realworld-app/pull/434) and
[PR #435](https://github.com/haideearus/cypress-realworld-app/pull/435)
reached protected merge. The second needed operator assistance. Its measured
worker can only review that repair. The earlier #418 qualification belongs
to another controller. Keep the one-worker limit, production hold, required
checks and zero additional spend in force throughout.

1. Pause pickup and automatic merging on an idle ledger. Remove the spent
   #433 selector. Verify the [main check](https://github.com/haideearus/cypress-realworld-app/actions/runs/52233112983)
   is settled. Review the setup against `2b584bfc` on
   `codex/442-restore-regular-pickup` through the `regular-setup` owner path.
   Keep [#443](https://github.com/haideearus/cypress-realworld-app/issues/443)
   open and unlabeled. A green checkout on protected main must measure
   the actual controller and SDK with zero model calls.
2. Run `qualification-evidence.cjs` → `renewal.preparePermit` with that
   commit, original main run ID, API, ledger and current private cost
   authorization. Append only the resulting record to the registry on
   `codex/442-bind-label-exercise`. Keep the old records. Use the
   `label-permit` owner path. Require a separate independent verdict,
   both checks, a protected merge and passing main CI on each PR.
3. After the permit lands, apply `factory-ready` only to #443 and set
   `FACTORY_ORDINARY_PILOT_ISSUE` to `443`. Use the single-exercise
   supervision steps above with this number. Keep general pickup off.
   The first coding session submits just the regression through
   `submit_regression`. After the expected one-turn interruption, verify
   the scanned, formatted test survives a clean restore. The next session
   can edit just the transaction utility and the evidence file. The
   first query has at most 900,000 units. The two coding sessions share
   1,200,000 of the ticket's 1,500,000 units. Reserve at least 300,000 for
   independent review. An invalid or ambiguous result must hold.
4. Replay the submitted test independently against the protected parent
   and the proposed fix in disposable checkouts. Verify that a filter for
   2,007 to 2,010 cents displays `$20.07 - $20.10` and that the default
   range still displays `$0 - $1,000`. Confirm a separate review passes on
   that head. Use the merge-only window and settle main CI. Pause and
   clear the selector. The ticket should await human deployment approval.
5. On that exact release, generate `renewal.prepareActivation`. It reads
   both observers, the provider window, distinct session and usage records,
   patch bytes, both checks, protected squash and settled release CI.
   A missing result stops installation. Append only that version 2 record
   on `codex/442-install-regular-evidence` using the `regular-install` owner
   path. Both checks reproduce the record. After successful main CI,
   independently verify the code and review roles on the installed tree
   and refresh the zero-cost authorization. Only then resume ordinary
   single-ticket pickup. Leave production approval with the named owner.

The three owner paths use the existing protected bootstrap CLI and App.
Every reservation uses the exact pull, head, App verdict and two matching
waiting runs. A receipt for an earlier workflow or a different issue cannot
authorize this release. These instructions describe the required evidence.
They do not certify that the exercise or installation has passed.
