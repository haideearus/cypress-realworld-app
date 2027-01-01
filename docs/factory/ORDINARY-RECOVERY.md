# Recover six published repairs

[Maintenance ticket #510](https://github.com/haideearus/cypress-realworld-app/issues/510)
covers one automatic correction on each of six original bot branches. The
maintenance PR changes the worker and tests only. It does not publish an app
change or close any of these tickets.

| Ticket | Existing PR | Verified failure | Action on the same PR |
| --- | --- | --- | --- |
| [#451](https://github.com/haideearus/cypress-realworld-app/issues/451) | [#453](https://github.com/haideearus/cypress-realworld-app/pull/453) | [Review gate](https://github.com/haideearus/cypress-realworld-app/actions/runs/52359906948) | Keep the recipient search fix and regression intact. Refresh both checks. |
| [#452](https://github.com/haideearus/cypress-realworld-app/issues/452) | [#454](https://github.com/haideearus/cypress-realworld-app/pull/454) | [Review gate](https://github.com/haideearus/cypress-realworld-app/actions/runs/52400668094) | Keep the bank Delete button fix and regression intact. Refresh both checks. |
| [#470](https://github.com/haideearus/cypress-realworld-app/issues/470) | [#472](https://github.com/haideearus/cypress-realworld-app/pull/472) | [CI](https://github.com/haideearus/cypress-realworld-app/actions/runs/52585773606) | Match the required marker in the sign-up field label without matching another field. |
| [#473](https://github.com/haideearus/cypress-realworld-app/issues/473) | [#477](https://github.com/haideearus/cypress-realworld-app/pull/477) | [CI](https://github.com/haideearus/cypress-realworld-app/actions/runs/52620848777) | Infer the transaction detail machine types and access optional results safely. |
| [#476](https://github.com/haideearus/cypress-realworld-app/issues/476) | [#479](https://github.com/haideearus/cypress-realworld-app/pull/479) | [CI](https://github.com/haideearus/cypress-realworld-app/actions/runs/52636830530) | Use the DOM matchers installed by Vitest instead of loading the Jest runtime. |
| [#493](https://github.com/haideearus/cypress-realworld-app/issues/493) | [#498](https://github.com/haideearus/cypress-realworld-app/pull/498) | [CI](https://github.com/haideearus/cypress-realworld-app/actions/runs/52877397745) | Flush React updates before checking feed navigation and history. |

The two saved model reviews passed on the earlier commits. Their GitHub gates
failed. The worker keeps those receipts, and each corrected commit needs a new
independent review. The four CI corrections edit regression tests only. All
six app implementations retain the original Git blob identities.

## How a ticket moves

1. Regular supervision checks for a current worker, active stage, unsettled
   completion, unconfirmed merge and higher priority incidents. A ticket in
   progress comes first. The ordinary queue prefers an interrupted correction
   and then one eligible failed repair before admitting new work. A Claude
   quota pause also pauses new corrections, even though the branch update
   itself makes no model calls. This keeps the current review first.
2. The funded pickup checks the original owner issue, `factory-ready` label,
   criteria, publication, budget, CI attempt, review job and tested protected
   `main`. [The case list](../../scripts/factory/ordinary-recovery-cases.cjs)
   pins the original revisions and the only allowed file contents. A different
   failure, rerun, contributor edit or changed source file is ineligible.
3. For a failed CI run only, cancel the original waiting review gate if no
   runner was assigned and no step started. The journal records
   `ORDINARY_GATE_RETIREMENT_REQUESTED`. Wait for GitHub's cancellation,
   job and check records. Settle the original grant through the existing
   runner accounting path. A job that still says `waiting` after cancellation
   must have an exact cancelled run and a matching native check, completion
   time, attempt, PR and empty runner history. Ambiguity blocks the update.
4. Build a commit with tested main and the original PR head as parents.
   Verify the entire tree against main plus the two approved files. Record a
   one-use mutation, the original publication link, and both new check
   reservations in the same ledger transaction before moving the bot branch.
   Only a fast-forward is allowed. The worker checks the original runs again
   before saving the reservations and before each branch update. For #451
   and #452 the original failed job must still be the latest `Factory review
   gate` on that commit. Reopening or relabeling the PR can change this
   check even if the commit stays the same.
5. The journal records `ORDINARY_CORRECTION_PUBLISHED`. GitHub receives the
   branch update and runs `verify` and `Factory review gate`. The unbound
   correction joins the priority scan within the existing six-route limit
   instead of waiting for a full rotation through settled records. Fresh CI must
   succeed before the worker requests independent review. The gate checks
   the resulting review and CI against the new commit before protected merge.
6. Merge releases the worker. Render still waits for the owner's approval.
   [Verified release closure](VERIFIED-RELEASES.md) applies after the live
   release includes the fix and its required evidence is available.

## Limits and operator checks

- Each original ticket has one initial attempt and one retry for each of
  three operations. These are cancelling the unused gate, preparing the
  replacement commit and updating the original branch. The worker appends
  an `ordinary-cancel`, `ordinary-prepare` or `ordinary-send` receipt to
  `state.mutations` before the operation. Receipts follow the original
  route across restarts and changes to main. An interrupted attempt counts.
  The worker checks its window, enabled controls and cost authorization
  again immediately before writing.
- The queue stops allocating workers for an exhausted operation. It still
  observes late cancellation or delivery. A confirmed cancellation allows
  preparation to proceed. If the branch is still at the original commit
  after both sends, other eligible work can proceed. A moved branch stays
  with CI, and a reserved pair cannot be reused for a different commit.
- If a send is interrupted, the queue first checks the branch. If it moved,
  the worker leaves the saved checks in place for CI. If the branch is still
  at the original commit, the queue verifies the failure before allocating
  another worker. A rerun or superseding gate returns `HOLD_ORDINARY_RECOVERY`.
  The original history and both reservations remain intact. Only a valid
  retry can send the already prepared commit.
- The queue verifies the exact PR association before funding cancellation
  and again before the cancellation request. It checks the stored commit's
  parents and files before a send. A closed original PR, a draft, revised
  acceptance criteria or a different tested main can leave a correction
  unsent. The queue checks both the PR head and the branch before passing
  over a draft. A missing branch alone never proves that an interrupted send
  was withdrawn.
- A drill label or a saved drill record excludes the ticket before the
  scheduler allocates a worker. For a pending update the scheduler first
  checks for a late delivery. The worker repeats the drill check before
  writing, even if the scheduler previously approved the ticket.
- If the new independent review requests changes, the worker saves the
  verdict and usage, releases its slot and records
  `ORDINARY_CORRECTION_REWORK_REQUIRED`. The original PR stays open for
  investigation. There is no second coding session on that correction.
- The recovery uses the same lifecycle, attempts, grants and cost cap. It
  starts no coding session. Each new Claude Pro review can use only the
  remaining allowance. CI, review, completion, merge and first-main runner
  reserves must fit. There is no paid API fallback.
- The worker refuses to act on an unresolved original charge, a stopped
  ledger, a changed source, expired pickup authority, an exhausted budget
  or a second correction. Inspect the original ticket, linked run and
  `factory/state` together if evidence changes. Do not clear the ledger,
  force-push a branch, or treat a green check on an old commit as approval.
- Before commissioning the new worker, pause automatic pickup and merge,
  follow the protected owner review process for the maintenance PR, and
  require both checks. Its post-merge CI must measure the exact controller
  without inference. The measurement alone grants no model role. Follow the
  protected qualification process for this build before restoring regular
  pickup. Keep the one-ticket setting and the manual deployment hold.
- To interrupt recovery use the [factory stop controls](SAFETY-CONTROLS.md).
  Leave any existing reservation and PR in place. Resume only after the
  current branch, controls and saved evidence agree.

## Commissioning after protected review

The controller digest covers the new recovery code. Evidence for the
previous controller stays in the registry and cannot start this version.
This PR contains no role records, no live exercise and no app change.

1. Keep normal pickup and automatic merge paused during commissioning.
   Use the protected `ordinary-recovery` owner procedure for #511. Its base
   is `270f3d5b`. If main has changed, stop and recheck the setup. Require a
   current independent review, both protected checks and passing main CI
   with the model-free SDK report for the exact merged commit.
2. When authorized for qualification, create one new **unlabeled** owner
   issue using the exact title and body printed by the command below.
   Never relabel one of the six repairs for this exercise. The case covers
   a pending transfer request whose viewer and receiver IDs are both absent
   or blank. The helper currently reports a match in all three local test
   cases. The ticket must keep valid, equal IDs working.

   ```powershell
   node -p "JSON.stringify(require('./scripts/factory/qualification-exercise.cjs').receiverTicket, null, 2)"
   ```

3. Use `qualification-evidence.cjs` → `correction.forIssue(number).preparePermit`
   with the protected main receipt, current zero-cost authorization and the
   new issue number. The first registry-only change on
   `codex/510-bind-receiver-measurement` uses the
   `ordinary-recovery-permit` owner procedure. It must append exactly one
   permit after the 30 existing records. No issue number supplied to a
   workflow can install that permit.
4. After the permit is installed, follow
   [Running the single exercise](V3-QUALIFICATION.md#running-the-single-exercise)
   using the new issue number for `FACTORY_ORDINARY_PILOT_ISSUE`. Recheck
   the source and issue text before adding `factory-ready`. The hosted
   scheduler skips numeric pins. Use the trusted operator's funded
   supervision window, with regular pickup paused and no paid API path.
   The first coding session submits a test. Its continuation can edit the
   source and evidence only. Require a passing independent review on the
   exact commit and both protected checks. The separate merge-only window
   permits no model sessions. After the protected squash, account for its
   first green main CI and restore paused controls. Keep every receipt.
5. Use `correction.forIssue(number).prepareActivation` to reconstruct the
   two role proofs from the exercise. On
   `codex/510-install-recovery-roles`, the
   `ordinary-recovery-install` procedure admits only the verified registry
   append. Both registry changes require separate review and both checks.
   Clear the exercise pin before resuming normal work. Only restore regular
   pickup after this build has both installed roles, one slot, working cost
   controls and the manual deployment hold.

## Local verification

Run `node --test scripts/tests/factory-ordinary-recovery.test.cjs` with
the repository's pinned Node version, then `yarn test:factory`. The recovery
suite uses synthetic GitHub responses and a disposable ledger. It cannot
refresh a real PR, cancel a real job or invoke a model.

The tests exercise eight consecutive pickup windows with persistent
failures, late cancellation and delivery, a lost ledger acknowledgement
and stop or cost changes during a write. They also check that another
eligible issue can proceed after a withdrawn or stale correction and that
a fresh review records both passing and changes-requested outcomes.

For the application regression check, use a separate checkout at
`270f3d5bb5c973543fb80d30e2014ab14f6feb62`. For each original head, read
its test as UTF-8 bytes with LF endings and apply `repairTest` from the case
list. With only the six tests overlaid, all six files failed locally and
20 of 27 tests failed. Overlaying the six original implementation blobs
made all 27 pass. Type checking and lint passed. The full prepared app
suite passed 204 tests and skipped two. Each test file also passed with
only its own app fix present (4, 3, 4, 3, 4 and 9 cases in table order).
These local results do not replace
the required GitHub checks.
