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
   and then one eligible failed repair before admitting new work.
2. The funded pickup checks the original owner issue, `factory-ready` label,
   criteria, publication, budget, CI attempt, review job and tested protected
   `main`. [The case list](../../scripts/factory/ordinary-recovery-cases.cjs)
   pins the original revisions and the only allowed file contents. A different
   failure, rerun, contributor edit or changed source file is ineligible.
3. For a failed CI run only, cancel the original waiting review gate if no
   runner was assigned and no step started. The journal records
   `ORDINARY_GATE_RETIREMENT_REQUESTED`. Wait for GitHub's cancellation,
   job and check records. Settle the original grant through the existing
   runner accounting path. Pending or ambiguous evidence cannot be used.
4. Build a commit with tested main and the original PR head as parents.
   Verify the entire tree against main plus the two approved files. Record a
   one-use mutation, the original publication link, and both new check
   reservations in the same ledger transaction before moving the bot branch.
   Only a fast-forward is allowed. A lost response can resume the saved
   commit. A changed ref cannot be overwritten.
5. The journal records `ORDINARY_CORRECTION_PUBLISHED`. GitHub receives the
   branch update and runs `verify` and `Factory review gate`. Fresh CI must
   succeed before the worker requests independent review. The gate checks
   the resulting review and CI against the new commit before protected merge.
6. Merge releases the worker. Render still waits for the owner's approval.
   [Verified release closure](VERIFIED-RELEASES.md) applies after the live
   release includes the fix and its required evidence is available.

## Limits and operator checks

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

## Local verification

Run `node --test scripts/tests/factory-ordinary-recovery.test.cjs` with
the repository's pinned Node version, then `yarn test:factory`. The recovery
suite uses synthetic GitHub responses and a disposable ledger. It cannot
refresh a real PR, cancel a real job or invoke a model.

For the application regression check, use a separate checkout at
`270f3d5bb5c973543fb80d30e2014ab14f6feb62`. For each original head, read
its test as UTF-8 bytes with LF endings and apply `repairTest` from the case
list. With only the six tests overlaid, all six files failed locally and
20 of 27 tests failed. Overlaying the six original implementation blobs
made all 27 pass. Type checking and lint passed. The full prepared app
suite passed 204 tests and skipped two. These local results do not replace
the required GitHub checks.
