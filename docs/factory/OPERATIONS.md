# Operating the cloud factory

Documentation ticket: [#77](https://github.com/haideearus/cypress-realworld-app/issues/77).
This guide describes installed behavior. The [16 November evidence index](ACCEPTANCE-2026-11-16.md)
records what was observed and what remains unproven. Repository text is not owner
authorization, a live settings source or a replacement for an enforced gate.

## Lifecycle implementation starting 29 November

### Checking PR jobs before GitHub assigns a runner

The staged V3 controller can inspect the four native PR CI jobs and the initial
review-status job from a trusted local checkout. Run this command to inspect
pending jobs with the existing GitHub repository sign-in.

```sh
node scripts/factory/pr-protection-host.cjs inspect scan-once
```

For a single job, use `inspect <run-id> <role>`. The roles are `ci-admission`,
`ci-app`, `ci-discovery`, `ci-verify`, and `review-status`. A legacy ledger
returns `HOLD_LEGACY_LEDGER`. A stopped V3 ledger returns `FACTORY_STOPPED`.
Inspection reads GitHub and leaves the ledger and the waiting job untouched.

On a trusted host running the reviewed revision, `approve watch` checks once
per minute until interrupted. It requires the V3 runner-time configuration,
a funded reservation for the ticket, repository evidence access, and a
Contents-write credential for the ledger. Set `FACTORY_QUOTA_APP_KEY_FILE`
to the local private signing-key path for the installed quota App. The host
records the claim on `factory/state` before using a separate repository-scoped
deployment token to approve that one waiting job. An uncertain callback leaves
the claim in place for reconciliation. This selection covers owner-triggered PR
events on the first attempt. The model review itself, review refresh, and
merge or deployment require their own funded stages.

The observation trial uses the same inspector with roles `trial-stage`,
`trial-observe`, and `trial-complete`. The watcher reads the exact bound runs
from the ticket and its paired completion reservation. The provider witness
pins the Software Factory bot identity observed on its runnerless probe.
Every trial approval rechecks the immutable workflow tag, worker authority,
reservation, and current stop state. When stopped, the controller cancels
and accounts for the matching bound companion without approving it.
The trial registry and immutable workflow authority must be installed before
the hosted lane can acquire work.
[GitHub probe job](https://github.com/haideearus/cypress-realworld-app/actions/runs/46918268674/job/143592257867)

The [29 November baseline](BASELINE-2026-11-29.md) records the refreshed refs,
worker/grant inventory, weekly planner failure and waiting deployment candidates.
The owner authorized sequential implementation with independent review, keeping
the existing Claude Pro and **USD 0 additional charges**. Read the
[cost-control evidence](ZERO-EXTRA-COST.md) and [cutover gates](CUTOVER.md) before
publication or activation. Private cost preflight remains required; no new live
model/deployment run is authorized by this documentation. The implementation plan
is in [the staged plan](../superpowers/plans/2026-11-29-factory-implementation-plan.md).

### Bootstrapping the owner PR lane with #403

PR #403 adds the verifiers that later owner PRs use on protected `main`. For #403 itself, the quota
App can release the same two required checks through a one-time reservation. It
binds PR #403, branch `codex/v3-regular-runtime-qualification`, protected base
`74439e05f533eca711f5188feeabd7ebc403bda8`, the independently approved head, its
merge tree and workflow blobs, and both native run IDs. Each check runs in its
existing quota environment. The quota App stops approving jobs as soon as `main`
advances. [PR #403](https://github.com/haideearus/cypress-realworld-app/pull/403)

1. Use a clean local checkout of the final #403 commit on the trusted operator
   host. Use the repository owner's GitHub sign-in with access to Actions evidence,
   repository settings, and Contents writes for `factory/state`. Load the current
   private `FACTORY_ZERO_COST_POLICY` and set `FACTORY_QUOTA_APP_KEY_FILE` to the
   installed quota App's private signing-key path. Keep the same paused pickup,
   strict required checks, zero Actions cache usage, and quiescent V3 controls
   listed [for normal owner PRs](#reserving-native-checks-for-an-owner-maintenance-pr).
   The private cost policy must cover both runner bounds when reserving and the
   job's runner bound when approving it.
2. Record the full commit SHA with `git rev-parse HEAD`, then click **Ready for
   review** on that commit. Use either independent evidence source below.

   - **Codex review.** Review the final commit in a separate Codex session.
     After a passing review, the authorized publisher for **Haide Factory
     Bootstrap Review** must create the successful **Factory bootstrap independent
     review** check for this exact PR, base, head, and tree. The verifier binds the
     GitHub App ID `6022589` and the same subject format used by [PR #400’s check](https://github.com/haideearus/cypress-realworld-app/runs/149852247809).
     Copy the numeric check-run ID from that check’s GitHub link. A local review
     report can guide the publisher. The gate reads the check directly from GitHub.
   - **GitHub approval.** Have a separate repository collaborator with write or
     admin permission submit a substantive **Approve** review on that exact head.
     Copy the numeric ID from the `#pullrequestreview-…` link.

3. Open **Checks** on #403 and record the two waiting first-attempt **run IDs** on
   that head. Use the `Factory CI / verify` run from the final commit and the
   newest `Factory review status / Factory review gate` run for the same head,
   usually the run created by **Ready for review**. The Actions URL begins
   with `…/actions/runs/RUN_ID`. Use the number after `runs/`.
4. Reserve the exact pair. Use the full commit SHA for `HEAD` and the recorded
   numeric IDs for the other placeholders. Use the command for your evidence source.

   ```sh
   node scripts/factory/owner-pr-bootstrap-cli.cjs reserve-app HEAD CHECK_RUN_ID VERIFY_RUN_ID REVIEW_RUN_ID
   ```

   For a GitHub approval from a collaborator, use:

   ```sh
   node scripts/factory/owner-pr-bootstrap-cli.cjs reserve HEAD REVIEW_ID VERIFY_RUN_ID REVIEW_RUN_ID
   ```

   Inspect the waiting CI job and approve it through the quota App.

   ```sh
   node scripts/factory/owner-pr-bootstrap-cli.cjs inspect verify HEAD
   node scripts/factory/owner-pr-bootstrap-cli.cjs approve verify HEAD
   ```

5. Wait for `verify` on that run to succeed. Inspect the waiting review job and
   approve it. The review job verifies the same native CI run and the still-current
   independent approval before it can pass.

   ```sh
   node scripts/factory/owner-pr-bootstrap-cli.cjs inspect review HEAD
   node scripts/factory/owner-pr-bootstrap-cli.cjs approve review HEAD
   ```

6. After both original runs are terminal, settle their usage. Immediately before
   clicking **Merge pull request**, run the read-only merge check. Continue only
   with `OWNER_PR_BOOTSTRAP_MERGE_READY` and both GitHub required checks green on
   that head. The squash must land before the reservation expires.

   ```sh
   node scripts/factory/owner-pr-bootstrap-cli.cjs settle
   node scripts/factory/owner-pr-bootstrap-cli.cjs check-merge HEAD
   ```

The bootstrap permits one reservation. Leave the PR head, labels and ready state
as they were at reservation. If a check is superseded, the head or independent
approval changes, the cost authorization expires, or CI fails, further approvals stop.
Cancel any remaining waiting jobs for the reserved pair in GitHub and settle
after the two original attempts are terminal. An ambiguous App approval stays
on hold until the original run can be reconciled. A later GitHub rerun can leave
the original attempts accountable, while merge readiness still requires both
original checks to be current. This sequence uses zero Claude calls. Automatic
pickup stays paused and the owner merges through GitHub. Post-merge `Factory CI`
on `main` follows its own protected admission rules.

### Installing capped checkpoint recovery for #339

Use the owner checkout of the independently reviewed
`codex/v3-339-capped-checkpoint-recovery` branch against protected
`731e679d82712374b9bb9a22f13f9eca073681ce`. The bootstrap requires the
settled #415 receipt, a matching review App verdict and the two pinned native
workflows. Keep automatic pickup, events, discovery and merging off. Keep the
deployment hold on. A fresh private $0 authorization must cover the job pair.

Run the following on the trusted owner host with the current PR number, exact
head, review App check ID and first-attempt workflow run IDs. Wait for
`verify` to succeed before inspecting the review and for both jobs to finish
before settlement.

```sh
node scripts/factory/owner-pr-bootstrap-cli.cjs reserve-checkpoint-app PR HEAD CHECK_RUN_ID VERIFY_RUN_ID REVIEW_RUN_ID
node scripts/factory/owner-pr-bootstrap-cli.cjs inspect-checkpoint verify HEAD
node scripts/factory/owner-pr-bootstrap-cli.cjs approve-checkpoint verify HEAD
node scripts/factory/owner-pr-bootstrap-cli.cjs inspect-checkpoint review HEAD
node scripts/factory/owner-pr-bootstrap-cli.cjs approve-checkpoint review HEAD
node scripts/factory/owner-pr-bootstrap-cli.cjs settle-checkpoint
node scripts/factory/owner-pr-bootstrap-cli.cjs check-merge-checkpoint HEAD
```

Approve only a matching `READY` result. Require the exact green pair and
`OWNER_PR_BOOTSTRAP_MERGE_READY` before the protected squash. The follow-up
owner-main job records a model-free SDK measurement. This bootstrap cannot
change the capability registry or resource policy. See
[capped coding recovery](RUNTIME-METERING.md#capped-coding-recovery) for the
separate live evidence requirement.

### Renewing the paused #373 pilot

Use this route after the renewal setup merges. The [#408 record](https://github.com/haideearus/cypress-realworld-app/pull/408)
identifies the reviewed issue, accepted criteria and resource profile. Its old
billing dates and runtime measurements remain historical evidence. A new
protected measurement covers the updated controller. A new private billing
authorization can then cover the **same measured commit** without another
registry edit, PR, model session or workflow dispatch.

#### Install the change once

1. Keep the factory in `runner-time` mode with `FACTORY_ENABLED=true`,
   `FACTORY_MAX_CONCURRENT_TICKETS=1` and `FACTORY_DEPLOYMENT_HOLD=true`.
   Leave automatic, ordinary and event pickup, auto-merge and discovery off.
   The owner path requires strict `verify` and `Factory review gate` from
   GitHub Actions. Leave the existing issue selector parked.
2. Use `codex/v3-pilot-renewal` from `54a079eb7be5326ee87337727a147629d70ee0d2`.
   The setup is scoped to the settled #408 receipt, the listed files and
   the two exact workflow versions. Obtain an independent Bootstrap Review
   App verdict for the exact head and tree. Mark the draft **Ready for review**
   and identify the latest first-attempt pair for that head, including any
   replacement review-status job. On the clean reviewed checkout
   with the current private zero-cost policy, use that waiting pair.
   Substitute the full SHA and numeric IDs in the commands below.

   ```sh
   node scripts/factory/owner-pr-bootstrap-cli.cjs reserve-pilot-renewal-app PULL HEAD CHECK_RUN_ID VERIFY_RUN_ID REVIEW_RUN_ID
   node scripts/factory/owner-pr-bootstrap-cli.cjs inspect-pilot-renewal verify HEAD
   node scripts/factory/owner-pr-bootstrap-cli.cjs approve-pilot-renewal verify HEAD
   ```

   Wait for `verify` to succeed. Inspect and approve `review` with the same
   head. Once both original checks complete, use `settle-pilot-renewal` and
   `check-merge-pilot-renewal HEAD` with this CLI. Merge through GitHub only
   while the result and both required checks are green.
3. On the resulting protected squash commit, use the existing
   `owner-main-ci-cli.cjs inspect MAIN_SHA MAIN_RUN_ID` and
   `approve MAIN_SHA MAIN_RUN_ID` operations. Wait for successful first-attempt
   push CI on `main`, including **Run protected model-free SDK qualification**.
   Use this new commit and run, even if an older CI job is green.

#### Record or renew permission

Use a clean LF checkout of the exact tested `main` commit on the owner's
machine. Verify the current billing controls and load the matching, unexpired
private `FACTORY_ZERO_COST_POLICY` through the usual secure operator setup.
Keep private values out of commands, logs, the ledger and the PR. The hosted
worker and private approver must independently validate that same policy.
An expired policy, paid route, active worker or changed protection blocks the
operation. No Claude credential is needed in this shell.

```sh
node scripts/factory/manual-v3-pilot-cli.cjs inspect-renewal MAIN_SHA MAIN_RUN_ID
node scripts/factory/manual-v3-pilot-cli.cjs renew MAIN_SHA MAIN_RUN_ID
```

The first command is read-only. The second performs all checks itself and
writes only after rechecking the checkout, settings, ticket, policy, protected
CI and ledger revision. It stores a public, model-free observation and the
authorization dates and digest in `manual-pilot/373/MAIN_SHA/history/` on
`factory/state`. The current pointer changes atomically with the record.
Only the digest and expiry of the current authorization are needed for
identification. Historical receipts, attempts, grants and runner totals stay
intact. Repeating an identical renewal returns `MANUAL_AUTHORIZATION_CURRENT`.

When the policy expires, verify the controls again and repeat `renew` with
the same SHA and run ID. A replacement needs a later verification and later
expiry with time left for the stage, completion and two pickup windows.
The first registration requires the original job log. A later renewal can
reuse the saved report while the protected CI receipt, issue, controller,
SDK lock and profile still match. The owner checks the job details and
original expiry against GitHub. Hosted pickup, stage workers and the owner
check the full sequence of renewals at the pinned ledger revision. A missing
row, an unavailable history or a restored older approval blocks use, even
while the earlier policy is still valid. Hosted jobs use their existing read
access to the ledger. Only private owner operations need the protected CI
receipt. If evidence changes or disappears, stop and investigate.
Do not advance dates by hand or replay a spent grant. If a write is
interrupted, inspect before retrying.

#### If a reserved job has not started

The latest safe start is earlier than the billing expiry. The remaining
time must cover the worker, its completion job and two pickup windows.
When the window closes after reservation, leave the original pair in place.
After verifying a fresh zero-cost policy, use the same `inspect-renewal`
and `renew` commands above with the original protected commit and CI run.
This operation only updates the authorization. A separately authorized
funded pickup can send the same pending code or review job once. The stage
and completion grants, review reserve, recorded usage and attempts stay
unchanged. An independent review still needs its original publication and CI.

If the sender recorded a dispatch marker and then stopped before making
the request, only that sender can record a deferral and return the pair to
pending. A lost response remains unconfirmed. Keep that reservation for
reconciliation with the original GitHub run. A missing run alone does
not prove that GitHub received no request. A stopped, withdrawn, running
or spent attempt cannot be reset by renewal.

**Stop here until the trial is authorized.** Renewal neither selects #373 nor
dispatches any work. The separate manual rebase below preserves all seven
prior non-model grants and the runner budget. It applies the standard
1,500,000 micro-USD estimated usage ceiling to the original lifecycle, with
300,000 set aside for review. These are usage limits on an included subscription.
Additional spending remains zero. After coding, permission can be renewed for
a still-unused review on the same controller. One grant per model role,
independent review and manual production approval still apply.

### Preparing the manual V3 pilot for issue #373

Steps 1 through 3 below document the completed setup through #408. For
renewal, follow [the current procedure](#renewing-the-paused-373-pilot)
above. Proceed to step 4 only after separate authorization.

The setup uses the existing lifecycle for [issue #373](https://github.com/haideearus/cypress-realworld-app/issues/373).
That ticket already has triage receipts. Rebinding it updates its base revision
while preserving the whole runner budget and all grants and usage. The setup
starts from `980c1148e43011f3a0890380db36f658e3374add`. It keeps
`verify` and `Factory review gate` required throughout.

1. Keep automatic pickup, event pickup, ordinary pickup, automerge and
   discovery false, the factory enabled in `runner-time` mode, the one-ticket
   limit at `1`, and the deployment hold true. Independently review the setup
   PR through the bootstrap review App, then mark the same commit ready for
   review. Use the exact PR head and first-attempt waiting run IDs with the
   dedicated owner bootstrap commands.

   ```sh
   node scripts/factory/owner-pr-bootstrap-cli.cjs reserve-trial-app PULL HEAD CHECK_RUN_ID VERIFY_RUN_ID REVIEW_RUN_ID
   node scripts/factory/owner-pr-bootstrap-cli.cjs inspect-trial verify HEAD
   node scripts/factory/owner-pr-bootstrap-cli.cjs approve-trial verify HEAD
   ```

   After `verify` passes, inspect and approve `review` with the same commands.
   Run `settle-trial`, then `check-merge-trial HEAD` with the same CLI immediately
   before merging. Merge through GitHub before the reservation expires, while
   the merge check and both required checks pass.

2. Record the squash commit and its waiting `Factory CI / main` run ID. Use a
   clean checkout with LF line endings and a current private zero-cost policy
   bound to the hosted controller. Use the installed quota App key with the
   same protected operator credentials as for other CI approvals.

   ```sh
   node scripts/factory/owner-main-ci-cli.cjs inspect MAIN_SHA MAIN_RUN_ID
   node scripts/factory/owner-main-ci-cli.cjs approve MAIN_SHA MAIN_RUN_ID
   ```

   The job runs model-free tests and measures SDK startup, close and abort
   inside the protected runner. Its success is needed on the exact `main`
   revision. The original owner push for #403 stays in its existing denied
   environment. The controller rechecks branch protection and the waiting job,
   then reads the ledger again after checking the operator checkout. A Stop
   recorded during that checkout check holds the approval. If the controller
   confirms the approval was never sent, it can restore the claim to pending
   while preserving newer ledger state. An uncertain callback stays held for
   reconciliation against the original run. The runner checks its zero-cost
   authorization deadline after its final ledger read.

3. Generate the single-issue capability record from the successful protected
   setup job using the same unexpired zero-cost policy that authorized that job.
   The receipt binds the policy digest and expiry. The reviewed ticket runner
   profile supplies the cleanup allowance. The source checkout, controller and
   SDK digests, quota App approval and terminal evidence must also verify.
   Add only the returned `record` to `scripts/factory/runtime-capabilities.json`
   on branch `codex/v3-373-runtime-proof`. Have the App independently review the
   exact registry PR. Use the scoped bootstrap checks and then pass protected
   owner-main CI for its squash before arming the pilot.

   ```sh
   node scripts/factory/manual-v3-pilot-cli.cjs proof MAIN_SHA MAIN_RUN_ID
   node scripts/factory/owner-pr-bootstrap-cli.cjs reserve-registry-app PULL HEAD CHECK_RUN_ID VERIFY_RUN_ID REVIEW_RUN_ID
   ```

   The registry reservation requires enough time for both checks under the
   exact policy recorded in the setup CI receipt. The reservation expires by
   that policy's expiry. Use `inspect-registry` and `approve-registry` for each
   job, `settle-registry` after both finish, and `check-merge-registry HEAD`
   before merging. The approved setup CI report remains the evidence when
   only the capability registry changes. Once the registry PR merges, use
   `owner-main-ci-cli.cjs` to verify its exact squash commit too.

   PR #408 has a single protected recovery path for its settled parser-fetch
   failure. The original reservation and settlement stay in the ledger. The
   recovery PR must use `codex/v3-408-registry-recovery` from `a4c372cf` and
   carry an exact-head Bootstrap Review App verdict. With a current private
   zero-cost policy for that checkout, reserve its original waiting check pair
   using `reserve-registry-recovery-app PULL HEAD CHECK_RUN_ID VERIFY_RUN_ID
   REVIEW_RUN_ID`. Use `inspect-registry-recovery` and
   `approve-registry-recovery` for `verify` first and `review` after CI
   passes. Finish with `settle-registry-recovery` and
   `check-merge-registry-recovery HEAD`. Both required checks must pass before
   the recovery squash.

   PR #409 passed both checks and its squash at `c1710e2e` passed protected
   model-free main CI. Its original cost window became too short to reserve
   both checks for #408. Keep the failed #408 receipt and the successful #409
   receipts unchanged. Leave #408 on its existing head until the following
   protected requalification is complete.

   * Use `codex/v3-408-protected-requalification` from `c1710e2e`. This setup
     has one separate ledger entry. It requires the exact #408 failure, the
     #409 settlement, an unused #408 retry and a fresh Bootstrap Review App
     verdict on the setup tree. Keep pickup paused and the pilot disarmed.
   * In the reviewed checkout with a current private zero-cost policy, use
     `owner-pr-bootstrap-cli.cjs reserve-registry-requalification-app PULL
     HEAD CHECK_RUN_ID VERIFY_RUN_ID REVIEW_RUN_ID`. Use
     `inspect-registry-requalification` and `approve-registry-requalification`
     with `verify HEAD` first and `review HEAD` only after CI passes. Run
     `settle-registry-requalification` and `check-merge-registry-requalification HEAD`.
     Squash only after both required checks pass.
   * Approve and verify the protected main CI for that exact squash via
     `owner-main-ci-cli.cjs`. Its first attempt must include the model-free
     SDK report. The controller changed, so the #409 report cannot attest
     the new controller. No model or pilot runs in this setup.

   Generate the record in that tested checkout with
   `manual-v3-pilot-cli.cjs proof MAIN_SHA MAIN_RUN_ID`. Keep the original
   main CI policy when it still has enough time. If the private window is
   short or expired, use current zero-cost evidence verified at or after CI
   completion. A renewal binds the new policy digest and expiry to
   the same #373 proof. The historic authorization, completion time, tested
   tree and terminal digest remain independently verifiable. Never change
   old dates or put private controls into the repository. The proof command
   returns `HOLD_MANUAL_PILOT_COST_WINDOW` if a valid policy has 4,321,998 ms
   or less remaining. Allow time for the App verdict and reservation. If the policy
   changes before reservation, regenerate the proof and obtain a new verdict.

   Update #408 from that tested `main` and replace its proposed record with
   the fresh record. Its diff must append exactly one record and preserve
   the existing registry. Publish a new Bootstrap Review App verdict for that exact
   head. Reserve only the new first-attempt pair for #408 with
   `reserve-registry-retry-app 408 HEAD CHECK_RUN_ID VERIFY_RUN_ID REVIEW_RUN_ID`
   under the policy bound to the fresh proof. Use `inspect-registry-retry`
   and `approve-registry-retry` in the same order, then
   `settle-registry-retry` and `check-merge-registry-retry HEAD`. The combined
   runner bounds must fit the proof policy at reservation. A failed retry is
   terminal for this path. These operations leave pickup paused and #373's
   lifecycle and budget untouched.

4. For a separately authorized trial, save the existing
   `FACTORY_ORDINARY_PILOT_ISSUE` value and set it to `373`. Keep the paused
   settings from step 1 and use a hosted private cost policy matching the
   installed capability. In a clean checkout of the current protected head,
   inspect and then rebind the queued lifecycle. Replace `MAIN_SHA` with the full
   commit SHA of that checkout. The rebind is permitted once while its history
   has only terminal triage and companion grants.

   ```sh
   node scripts/factory/manual-v3-pilot-cli.cjs inspect MAIN_SHA
   node scripts/factory/manual-v3-pilot-cli.cjs rebase MAIN_SHA
   node scripts/factory/supervision-sponsor-cli.cjs --manual-373 MAIN_SHA
   ```

   The last command requires the installed sponsor App and starts the bound
   funded supervision run. The operator's existing
   `FACTORY_SUPERVISION_PROTECTION_BINDING` must match the reviewed
   `factory-funded-supervision.yml` blob on the protected commit. Inspect and
   approve only that waiting `pickup` job
   through `pr-protection-host.cjs`. Inspect the matching #373 stage and its
   metered observer and completion jobs before releasing them through the quota
   App. After coding publishes its candidate, use the same manual sponsor
   command to bind or settle that candidate's original CI if needed. When
   exact-head CI passes, the next manual window can fund independent review
   on the same lifecycle. Use `inspect scan-once` to identify the original
   protected jobs and release only their bound run IDs. If review passes, settle
   the original review-status job. If the verdict requires changes, cancel only
   that original review-status run if it is still waiting. Once it is terminal,
   use the same manual sponsor to account for the original check grant. After
   that final pickup job is terminal, run the same sponsor command in the next
   ten-minute window. The sponsor can record the original pickup's measured
   time without starting another run. Confirm the original pickup has a
   settlement receipt before restoring the saved selector. Older pending
   windows rotate through the bounded scan, so an invocation that settles zero
   grants can require another check. The pilot permits one grant per model role
   and holds automatic merge and deployment.

The scoped record is used only for the #373 pilot. Regular coding and review
continue to require the separate live evidence and regular capabilities
described in the [runtime metering guide](RUNTIME-METERING.md#remaining-activation-evidence).

### Recovering a recently dispatched stage or completion

A workflow dispatch can return a run number while GitHub is still filling in the
first attempt. For a newly sent stage or completion the controller can reread
that exact attempt three times after the first read. Delays total four seconds.
A missing title, actor, status or a 404 for the exact run can prompt another
read. Gateway retries stay with the HTTP client. A contradictory actor, head
or attempt fails verification. Only a recognized status and the full identity
check can bind the job. No retry sends a second dispatch.

After reserving CI and review for a new code publication, the controller can
also reread the ledger when it still sees the exact pre-write revision. It
requires the committed revision and the matching route before publication.
A stop, unreadable revision, competing write, replay or persistent lag holds
publication. If the hold persists, keep the first grant and check the matching
workflow run and ledger revision during supervised recovery. Do not retry the
model to recover a GitHub handoff.

#### Install the #342 handoff fix

The owner preparation uses branch `codex/v3-342-consistent-handoffs` on
protected parent `5a3babd90bf82323a4e35178f631838762829d68`. It checks the
settled #413 receipt, limits the changed paths and pins both workflow blobs.
Use the same paused controls, zero-cost evidence, clean reviewed checkout
and independent Bootstrap Review App check as the previous pilot setup.
The trial must have released its slot and settled its grants first.

From the trusted operator checkout, substitute the reviewed commit and the
first-attempt run IDs for this PR. Require a passing inspection before each
approval and a successful verify job before approving review.

```sh
node scripts/factory/owner-pr-bootstrap-cli.cjs reserve-handoff-app PULL HEAD CHECK_RUN_ID VERIFY_RUN_ID REVIEW_RUN_ID
node scripts/factory/owner-pr-bootstrap-cli.cjs inspect-handoff verify HEAD
node scripts/factory/owner-pr-bootstrap-cli.cjs approve-handoff verify HEAD
node scripts/factory/owner-pr-bootstrap-cli.cjs inspect-handoff review HEAD
node scripts/factory/owner-pr-bootstrap-cli.cjs approve-handoff review HEAD
node scripts/factory/owner-pr-bootstrap-cli.cjs settle-handoff
node scripts/factory/owner-pr-bootstrap-cli.cjs check-merge-handoff HEAD
```

Merge only through both required checks. After merge, the protected owner-main
job measures the SDK again because the trusted controller has changed.
It makes no model calls. This procedure grants no additional coding attempt,
regular runtime capability or approval to deploy.

### Reserving native checks for an owner maintenance PR

The V3 owner-PR lane pairs independent GitHub review with the native `verify` and
`Factory review gate` jobs. It makes no model calls. The operator host and protected
`main` must already trust the owner-PR verifiers. A PR introducing those verifiers
uses separately protected admission. [Bootstrap for #403](#bootstrapping-the-owner-pr-lane-with-403)

1. Use a reviewed operator checkout and the repository owner's GitHub sign-in with
   access to repository settings, Actions evidence, and Contents writes for
   `factory/state`. Load the current private `FACTORY_ZERO_COST_POLICY` on the host
   and set `FACTORY_QUOTA_APP_KEY_FILE` to the installed quota App's signing-key path.
   The lane requires a quiescent V3 ledger with Stop clear, `FACTORY_LIFECYCLE_MODE=runner-time`,
   `FACTORY_ENABLED=true`, `FACTORY_DEPLOYMENT_HOLD=true`, and `false` for
   `FACTORY_AUTOMATION_ENABLED`, `FACTORY_EVENT_PICKUP_ENABLED`, `FACTORY_DISCOVERY_ENABLED`, and
   `FACTORY_AUTOMERGE_ENABLED`. Ordinary pickup must be false or unset. The lane
   also verifies strict protection for both Actions checks and zero Actions cache usage.
2. Open or update the ready owner-authored PR from a `codex/` or `owner/` branch in
   this repository against the current protected `main`. Eligible changes include
   application source and Cypress tests, factory documentation and tests, and
   edits to the existing activity journal modules. Workflow and trust-root changes
   need separate protected admission. Have an independent
   repository collaborator or member with write or admin permission submit a
   substantive **Approve** review on that exact head. Record the numeric GitHub
   review ID and both Actions **run IDs** from the waiting first-attempt
   `Factory CI` and `Factory review status` runs for the same head and base.
3. Reserve the pair and approve the CI job from the trusted host. Replace the
   capitalized names with their numeric values.

   ```sh
   node scripts/factory/owner-pr-cli.cjs reserve PR REVIEW_ID VERIFY_RUN_ID REVIEW_RUN_ID
   node scripts/factory/pr-protection-host.cjs approve VERIFY_RUN_ID ci-verify
   ```

4. Wait for the native `verify` job to succeed. The host then verifies that same
   CI run before approving the native review gate.

   ```sh
   node scripts/factory/pr-protection-host.cjs approve REVIEW_RUN_ID review-status
   ```

5. Once both original runs are terminal, settle their usage. Immediately before
   merging, check that the reviewed head, both native checks, and independent
   approval are still current. If the read-only check reports `OWNER_PR_MERGE_READY`,
   merge through normal branch protection.

   ```sh
   node scripts/factory/owner-pr-cli.cjs settle PR
   node scripts/factory/owner-pr-cli.cjs check-merge PR
   ```

   Settlement records usage even if the review was dismissed or the head moved.
   GitHub can display a green check after an approval is dismissed. The merge
   readiness check retrieves the current review and reviewer access directly.

For continuous operation on the trusted host, `node scripts/factory/pr-protection-host.cjs
approve watch` discovers both run IDs from the active reservation and enforces the
same approval order. The reservation lasts up to 24 hours. The private cost
policy must cover both runner bounds when reserving and the job's runner bound
when approving it.

Only one reservation may be pending. A stale head, changed approval, expired
cost authorization, or failed CI stops further approvals. If the host saved the
App claim before delivery started, another approval attempt can reuse it after
checking the evidence again. An ambiguous send holds that job for reconciliation
against the original GitHub run. If an admitted run fails or the candidate becomes
stale, cancel the jobs for that reservation that are still waiting, then settle the
original run pair after GitHub records their terminal outcomes. Settlement
preserves measured runner use and requires the recorded App claim for every job
that started. An overrun is recorded and blocks another reservation. After
settlement, a retry requires a changed head, a new first-attempt pair and
exact-head review, and enough remaining PR runner budget.

## 16 November operating snapshot

The 16 November values below are historical and must not be used as current settings.

At the dated evidence snapshot all three agent switches are **false**, the
durable stop is active and the usage ledger has no active ticket/reserved grant.
Monitoring, signed-in API journeys and feed-contract checking are **true**.
The automatic, dependency, monitor, manual agents, CI and deployment workflows
are enabled. Workflow enablement and factory enablement are separate controls.

The verified public app is https://haide-software-factory.onrender.com, release
`f5969ed32fbe29eaea475b958d33d30f9dd30d18`. Check current settings and release
again before any future live action; this snapshot will age.

## What happens when operation is authorized

| Lane                      | Trigger and eligibility                                                                                               | Work                                                                                                                                                                      |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Production monitor        | Enabled monitor; best-effort ticks at minutes 7 and 37 UTC                                                            | Health/readiness/frontend, synthetic login/session/feed/logout and optional pagination contract; persistent eligible failure publishes a receipt-backed maintenance issue |
| Safe functional discovery | 02:12 and 14:12 UTC or successful same-repository push CI for current `main` from the owner or trusted factory App    | Disposable browser checks including Settings save-and-reload and bank onboarding; one verified finding can publish a receipt-backed `factory-ready` issue                 |
| App maintenance           | Eligible event wake or Automatic factory at minutes 17 and 47 UTC; eligible `factory-ready` issue with trusted origin | Bounded coding, failing-before regression evidence, exact-head CI, independent review and protected merge                                                                 |
| Dependency maintenance    | Eligible event wake or hourly at minute 29 UTC; eligible Dependabot or verified alert repair PR against current main  | Version/source/advisory checks, exact-head CI, read-only independent review, fresh premerge checks and protected merge                                                    |
| Dependabot proposals      | Weekly Monday 06:15 Europe/Bucharest for version updates; native security updates separately                          | Dependency PRs; major-version proposals held by configuration                                                                                                             |
| Production deployment     | Successful current-main push CI                                                                                       | Prepare exact tested commit, wait for named human approval, request one Render deployment and verify the live release                                                     |

Scheduled times are GitHub trigger times. GitHub may delay or drop a scheduled
run, and a queue can delay execution after triggering. Event pickup offers
another path when an eligible event arrives. A model reservation requires
eligible work, and a monitor or browser ticket also requires a verified receipt.
[GitHub schedule behavior](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)

Jobs that reserve or update usage share the `factory-ledger` concurrency group.
`queue: max` lets up to 100 jobs wait in that group while one job holds the lock.
GitHub can cancel arrivals after the queue fills. The factory's own priority,
per-ticket usage, and active-ticket limits still apply at admission.
[GitHub concurrency settings](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idconcurrency)

### Ticket labels and evidence

| Source                         | Where the ticket and evidence appear                                                                                                              | What the factory uses for pickup                                                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Routine Dependabot update      | **Dependency maintenance** creates a tracking issue linked to the original Dependabot PR. Its run summary links the work.                         | The trusted native Dependabot PR and its existing gate. The tracking issue carries `factory-dependency-ready`.                                                         |
| Dependabot vulnerability       | **Dependabot alert intake** groups related alerts for the same package in the root lockfile.                                                      | `factory-dependency-ready` accompanies a compatible fix PR with verified provenance. `factory-dependency-held` shows a prerequisite and stays out of automatic repair. |
| Claude exploratory discovery   | **Proactive app discovery** shows the executed scenario coverage. **Verified discovery finding intake** links verified findings and their issues. | `factory-ready`, a verified source and current-main replay.                                                                                                            |
| Browser checks                 | **Safe functional discovery** shows the covered browser checks and links any verified issue that it creates.                                      | `factory-ready` and the recorded browser-check evidence.                                                                                                               |
| Production monitoring          | **Production monitor** shows the run and the linked incident.                                                                                     | `factory-ready` and a verified incident receipt.                                                                                                                       |
| App maintenance from the owner | The issue should include the symptom and acceptance criteria.                                                                                     | `factory-ready`. Add `factory-priority` for urgent eligible work.                                                                                                      |

See [Dependency maintenance](DEPENDENCY-MAINTENANCE.md) and
[Verified discovery finding intake](DISCOVERY-INTAKE.md) for evidence and recovery details.
See [Safe functional discovery](FUNCTIONAL-DISCOVERY.md) for its trigger checks
and the browser incident slot.

Optional event pickup and full activity notifications are documented in
[Events and activity](EVENTS-AND-ACTIVITY.md). The new enable flags default off;
merge alone does not initialize metadata, create a journal, activate a feature,
change the existing operating profile or prove email delivery. Follow that guide's
separately authorized preview and rollout after the protected implementation PR.

The synthetic journey uses a dedicated account. It creates/destroys its own
session, reads a bounded feed and checks pagination. It does not make payments,
edit profiles, create users or provide full rendered-browser coverage.

## Work and spending boundaries

Observed configured maxima: **20 new tickets per Bucharest day**, five coding
attempts per app ticket, ten reviews per ticket, four automatic retries, one
active ticket, 200 turns and 30 minutes per model session. A ticket can involve
multiple sessions; twenty tickets is not twenty calls or guaranteed Pro capacity.
Per-ticket counters are lifetime counts. Failures/interruption consume their
reservation; no reset, refund, ticket switch or fabricated approval is permitted.

Dependency work uses zero coding/retry sessions and at most one review per
distinct head within its lifetime/configured ceilings. New heads retain history.
Provider failures and invalid artifacts are held; a quota reset does not refund
consumed grants or automatically make an already-attempted head eligible.

Only `CLAUDE_CODE_OAUTH_TOKEN` is passed to the model action. The harness refuses
API-key/provider fallback configurations. Keep the owner's Claude **Usage credits /
extra usage off**; this account setting is not readable or enforceable by the
repository. Pro quota is shared and finite. Token expiry/revocation or exhausted
allowance can hold work; no uninterrupted AI service is promised. Review the
[subscription guidance](https://support.claude.com/en/articles/11145838-use-claude-code-with-your-pro-max-or-ultra-plan)
and [usage-credit controls](https://support.claude.com/en/articles/12429409-manage-usage-credits-for-paid-claude-plans).

Provider free allowances are separate from AI work limits. Check actual hosting,
database, build and bandwidth usage before extended operation; an installed Free
service is not proof of account-wide zero-overage settings. Render can sleep,
restart or suspend a free service; GitHub schedules can be delayed or disabled
after inactivity. See [Render Free limits](https://render.com/docs/free) and
[GitHub scheduling rules](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule).

## Read-only preflight while stopped

Use the pinned Node version from `.node-version` in this repository. The following
are **previews**; neither changes switches, resumes work or reserves a model:

```shell
node scripts/factory/stop.cjs
node scripts/factory/stop.cjs --resume
```

Inspect GitHub Actions variables, workflow enablement, current-main CI, pending
merges, active/reserved work, queue scope, credential validity, provider allowance
and failure/approval notifications. Do not paste credentials into tickets/chat.
The retained queued record is addressed by the existing narrow
[quarantine evidence](evidence/stale-run-43467058965/README.md), not by deleting
history or pretending that GitHub cancelled it.

A normal dependency workflow preview respects the durable stop and can report
`Factory stopped`. Do not remove the stop just to obtain an eligibility preview.
A separate read-only operator preflight is not a workflow admission or approval.

## Future activation requires separate authorization

Leave the current paused state unchanged during this documentation PR. After an
explicitly authorized operating preflight, continuous mode needs the three agent
switches true, the stop cleared through the supported owner command, monitoring
preserved, enabled pickup workflows and the existing protection/limits.

**Resume restores the saved profile.** At this snapshot its preview restores all
three agent switches **true**. Do not use that profile for a review-only or
merge-disabled authorization. Arrange an audited owner operation for the exact
authorized scope; do not edit ledger JSON manually or reset usage.

Only after the preview matches the authorization is the supported live command:

```shell
node scripts/factory/stop.cjs --resume --execute
```

This command itself changes controls and can allow scheduled work. It is not a
test or permission to act. Continuous mode does not require daily manual Run
workflow clicks or per-ticket switch toggles. Controlled single trials may pause
pickup workflows to prevent unrelated work; restore workflow enablement only
after verifying the intended paused/operating state.

## Production approval

1. Use the deployment run linked to successful **push CI for current main**.
2. Verify the full tested merge SHA in its preparation summary/job name.
3. The named owner `haideearus` reviews the **production** environment and clicks
   **Approve and deploy**, recording the commit and CI in the comment.
4. Wait for outcome `verified`, matching release, health, readiness and frontend.
   Archive the sanitized deployment artifact and its checksum before expiry.

No factory switch needs enabling to approve deployment. Approval may be made from
a phone while the PC is off. Main advancing invalidates an older candidate;
prepare a fresh eligible run/approval. An old unapproved deployment can hold the
production queue: verify its identity and that deployment has not begun before
cancelling that stale run, preserving its record. Never approve an old run to
clear the queue. An ambiguous Render hook request must not be blindly repeated.

## Blocked issues and recovery

Open **Automatic factory → latest run → Summary → Blocked work** for retained
ledger entries with their ticket or PR, attempts used, evidence and next action.
This view includes historical entries. GitHub shows whether the issue is still
open. Removing or reapplying `factory-ready` cannot change a recorded attempt.

A delayed retry has a timestamp and stays on its original issue. It waits for
new eligible work and still observes the daily, per-ticket and active-work
limits. The current automatic retry covers a confirmed GitHub gateway failure
before the coding model starts. Monitor and browser tickets must have an active
incident receipt. A Claude discovery ticket requires valid replay evidence for
the same current main commit as its first attempt. A held assessment with saved
CI or review can use the appropriate recovery operation after verifying the exact
PR head. Keep
all grants and counters. Give a repeatable workflow defect its own dedicated
harness maintenance ticket with links to the affected work and failed runs.

### Queue a retry after a harness fix

Use **Automatic factory → Run workflow** on `main`. Select
`queue-blocked-retry`, supply the original issue as **ticket** and its merged
harness fix as **fix_pr**, and leave **dry_run** checked for preview. The
operation verifies the original terminal failure, frozen ready issue,
unpublished branch, protected fix ancestry, and passing push CI for current
main. The owner confirms that the linked PR addresses this failure.

Uncheck **dry_run** to record one retry. Recording spends zero model
reservations. Once 30 minutes have elapsed since the failed job, normal pickup can use the
receipt after new eligible work. It rechecks the issue and successful CI on
main, and uses the next allowed attempt on the original issue. Published
repairs use their stage-specific recovery path.

### Record recovery without a code change

**Production monitor** can report recovery of a blocked repair when two
trusted scheduled observations confirm the same release and complete signed-in
checks. The **Acknowledge recovered monitor incident** workflow has a
`blocked_repair` option. Use its preview to verify the exact receipt again.
The owner confirmation is still required. This records observed recovery and
preserves the failed repair attempt, with no claim that a patch shipped.

### Route recurring harness faults

**Factory activity** tracks repeat failures at the trusted controller
validation and pinned secret scanner installation steps in push CI on main.
Two distinct failures at the same step within 24 hours can open one
`factory-priority` issue with both run links. The evidence is recorded
before publication so the next observer can reconcile a lost response. These
issues go through dedicated harness maintenance.

### Owner PR review waiting for GitHub quota

In **Factory agents → review**, **Check GitHub quota and pin owner PR head
without a reservation** can wait for a confirmed GitHub API quota reset within
its 65-minute total wait budget. This preflight holds no shared ledger lock and
uses no review reservation. Admission then checks that the PR head still matches
the exact preflight SHA before reserving a review. If preflight times out or the
head changed, inspect the run before starting a fresh review. Previously
consumed attempts remain in the ledger.

### Verify the automatic handoff

1. Leave an eligible alert repair PR and its ready label in place.
2. On **Dependabot alert intake**, look for a run started by completed push CI
   on current main. If it refreshed a proposal, verify the same PR has a new
   head and that the patch branch is up to date.
3. When CI passes on that PR, check **Factory event wake** for the receipt and
   **Dependency maintenance** for selection, analysis, CI, independent review,
   and protected merge. The scheduled pickups still cover missed events.
4. For discovery, link a completed report, verified finding, ready issue,
   repair PR, and protected merge. Record timestamps for both trials, including
   the PC-off window. Approve a production deployment only at the existing
   named environment gate.

## Stop and held work

The supported owner emergency command is:

```shell
node scripts/factory/stop.cjs --execute
```

For the legacy ledger it sets all three switches false, establishes a durable stop and attempts to
cancel executable agent parents, preserving grants/counters/audit. Confirm
`stopped: true`, no pending executable parents, no active/reserved work and the
expected variables. A false/error result is not success: save the three variables
false immediately, inspect retained run/lock evidence and complete owner recovery.
The observed 30.018-second active interruption is evidence, not a future SLA.
Stopping agents does not disable monitoring or reverse a production deployment.

For failed checks or provider/credential/hosting problems, read the sanitized
summary and preserve the consumed allowance. Do not rerun an entire workflow or
start another model merely to repair status metadata. Use the existing trusted
metadata-only gate when proof already exists. Uncertain merge intents use the
existing confirmation/reconciliation lane; never send another merge request
solely because GitHub metadata is delayed. See [dependency recovery](DEPENDENCY-MAINTENANCE.md).

Production monitor can close a blocked, unpublished feed incident after it
confirms recovery on the current live release. The acknowledgment record keeps
the original attempt and shows that the incident recovered without a shipped fix.
The [owner acknowledgment workflow](MONITOR-ACKNOWLEDGMENT.md) also remains
available. Scope mismatch, exhausted budget, destructive data, and uncertain
publication or merge stay held for the appropriate owner decision.

### Recover a first V3 review with no usable verdict

The normal review worker tells the reviewer which exact head to use and what
summary, findings and severity rules it will enforce. A rejected review still
ends in `HOLD_NORMAL_REVIEW_VERDICT`. The stage can also print a short
`Factory review rejection category` without publishing the reviewer's text.

| Category | What to check |
| --- | --- |
| `HEAD` | The full 40-character proposal SHA must match. |
| `FORMAT` | Check the fields, verdict choices and maximum of 20 findings. |
| `SUMMARY` | The summary must explain the evidence in 60 to 5,000 characters with enough meaningful words. |
| `FINDING` | Each finding needs a valid severity and specific message of 30 to 2,000 characters. |
| `CONFLICT` | A pass cannot include important or critical findings. Investigate before retrying. |

These categories are informational. They never authorize a retry or a merge.
Earlier runs with only the generic hold cannot establish which field failed.
A valid `changes_requested` remains a request for work. If the single retry
also fails, retain the hold and both charges. Repeating the operation does
not create a third opportunity on unchanged code.

The hosted supervisor needs read access to the metadata for
`factory-review-status.yml` and its list of first-page pull request runs for
the exact head. The existing sponsor handles only these two additional reads.
Funding the waiting gate still requires the bound job, passing CI and a
valid independent approval. The service uses this change only after a manual
deployment. A new controller also requires fresh runtime qualification.

Use the reviewed operator checkout and repository owner's sign-in for this local
operation. The V3 stop command sets the durable stop marker in the ledger and
reconciles active work. It leaves repository variables in place. To avoid
interrupting anyone, first run `node scripts/factory/stop.cjs` without flags.
For this procedure require V3, an empty run list, no pending dispatch or
completion, no unresolved merge, and a free worker slot. If work is running,
let it finish. Run the stop command above and confirm the durable stop.

For an ordinary correction such as [#477](https://github.com/haideearus/cypress-realworld-app/pull/477),
use the corrected head and its own CI and waiting gate. The original bot
publication, pinned plan, criteria, correction receipt and both workflow
identities must still match. Only a first unusable review qualifies. A prior
review on an earlier head still counts. This procedure never grants an
additional correction, changes the original coding attempt or renews the cap.

The original ticket must still be ready, open and unchanged. Normally its
first review must have a verified failed stage, a skipped observer, a single
`HOLD_NORMAL_REVIEW_VERDICT` record with a final usage report, and a settled
ledger charge matching that report. A changes-requested verdict, missing
accounting or prior retry cannot use this permission. The same bot PR must
still have passing CI and its original waiting review check on the same base
and head. If either commit moved, use the separate source recovery procedure.

The only other supported failure is the [first review of #479](https://github.com/haideearus/cypress-realworld-app/actions/runs/53256976316).
Its model step ran successfully. The observer failed with
`HOLD_STAGE_JOB_PROVENANCE` and recorded no usable verdict or usage.
The operator command authenticates that exact pair of jobs, the two original
approvals, workflow, ledger release, CI, policy and the hash of the packet
passed to the observer by GitHub. Missing logs or a mismatch keep it held.
The command never prints the packet or saves the review. It can only append
the reported usage to the original settled grant and queue one fresh review
in the same ledger update. The original failed outcome, runner time, usage
cap and prior events remain in place. The command cannot set a passing gate.
The new review must independently pass on that head. All other observer
failures stay held.

Use full commit IDs. RELEASE is the commit on `factory/state` that first
recorded the failed review's stage release. REVIEW, CI and GATE are the GitHub
run IDs of that model stage, passing PR CI and waiting review status respectively.

```sh
node scripts/factory/verdict-retry.cjs ISSUE PR HEAD BASE RELEASE REVIEW CI GATE
node scripts/factory/verdict-retry.cjs ISSUE PR HEAD BASE RELEASE REVIEW CI GATE --execute CONFIRMATION
```

Inspect the preview's request, remaining allowance and exact ledger revision
before using its confirmation digest. The owner command rechecks the evidence
before changing the ledger reference. It queues review only. The factory
remains stopped. Verify the original code and review grants, CI, quota and
ticket history are intact, with the same ticket queued for review. A changed
or ambiguous response requires a fresh ledger read before doing anything else.

Check the current spending controls and one-ticket limit before running
`node scripts/factory/stop.cjs --resume` in preview mode. If resumable and
authorized, append `--execute`. Let normal pickup claim the review. The
worker still needs authorization, its remaining budget and a fresh independent
verdict. Both required checks and a separate human production approval remain
in force. The retry command never starts a workflow or approves a job.

### Recover #433 after two unusable review results

The original patch on [#435](https://github.com/haideearus/cypress-realworld-app/pull/435)
has passing CI and two charged review attempts. Neither produced a usable verdict.
Keep the original ticket, bot PR, branch, all ten existing grants and the
remaining 417,780 micro-USD of API-equivalent Pro usage. Never buy credits.

1. Pause automatic work and discovery after the worker becomes idle. Keep the
   factory enabled for protected maintenance, deployment held and concurrency
   at one. Use the owner bootstrap CLI on the independently reviewed head
   of #437. The operation names are `reserve-verdict-app`, `inspect-verdict`,
   `approve-verdict`, `settle-verdict` and `check-merge-verdict`. Use the
   [protected owner procedure](V3-QUALIFICATION.md#original-protected-maintenance-changes)
   and confirm both required checks. Squash only the reviewed commit.
2. Settle the protected CI run on that exact main. Its model-free SDK report
   must match the checkout, controller and lockfile. On that host call
   `preparePermit` in `scripts/factory/verdict-upgrade.cjs` with the API,
   store, tested head, string run ID and current private cost environment.
   Stop if it returns no record. Append only the resulting review record to
   the runtime registry on `codex/436-review-measurement`. Obtain a separate
   independent review, use the same commands with `verdict-measurement` in
   place of `verdict`, and require both checks and green protected main again.
3. Use the durable stop with no active worker. In a clean checkout of the
   second release, read the failed review with `readHeldReviewRetryEvidence`
   and `requireVerdictFailure: true`. Verify the original stage log, settlement,
   checks and both protected squashes. Prepare the unchanged bot patch on this
   release. Use `queueHeldReviewRetry` before advancing the same branch.
   Confirm the reservation for the exact new head before publishing it.
   If the branch or evidence changes, stop and inspect the ledger.
4. Resume only the scoped worker with `FACTORY_ORDINARY_PILOT_ISSUE=433`.
   Keep broad pickup off and use the exact cost authorization in the permit.
   Bind the fresh CI run before funding it. Leave the review gate waiting
   until a real independent review passes on the new head. The existing
   merge worker still requires both protected checks. Bind and account for
   the release CI. A further hold never gives permission to reset counters.

This measurement grants no coding or general review capability. Before
restoring regular pickup on changed controller code, qualify the exact
controller and SDK for both roles. Production approval remains manual.

### Correct #435 after a verified request for changes

The [measured review](https://github.com/haideearus/cypress-realworld-app/actions/runs/52210602225)
on `124ee4c4` requested changes. Its
[settlement](https://github.com/haideearus/cypress-realworld-app/actions/runs/52211482192)
returned #433 to coding. It retains all 14 grants, including the two earlier
check reservations. There are 311,921 micro-USD of API-equivalent usage left
for review. These are accounting units against the existing subscription.

1. Pause pickup, merging and discovery while idle. Keep a single slot and
   the production hold. For the controller on `codex/439-published-rework`
   use the protected owner procedure above with `rework-retry` as the operation
   suffix. The first head failed the tracked-source scan on a public CI
   fingerprint. The controller now derives it from the route. Keep the failed
   job and the cancelled, unstarted gate settled. The one successor needs a
   fresh independent verdict and both required jobs. Check both and approve
   main CI on the protected squash.
2. On that exact checkout use `preparePermit` with `rework: true`, the current
   no-spend policy and the successful main measurement. Append just the new
   review-only record on `codex/439-review-measurement`. Independently review
   that PR and use the same procedure with `rework-measurement`. Require both
   checks again and verify the new main CI. Never reuse the previous proof.
3. Prepare the correction off-branch. The two parents, in order, are the
   current #435 tip and the second protected squash. The only changes from
   that squash are the two reviewed blobs in `published-rework.cjs`. Verify
   both trees and comparisons with `readPublishedReworkSource`. The branch
   must still point at the old tip.
4. Stop the idle worker. From the trusted owner host with authenticated
   job-log reads call `queuePublishedRework({ newBase, newHead }, confirmation)`.
   Confirmation is `rework:433:435:` followed by the two full SHAs separated
   by a colon, base first. This operation rereads the negative verdict and
   checks the evidence before the ledger commit. It reserves new CI and
   review status together. A lost acknowledgement requires inspecting the
   same reservation before continuing. Never reset a budget or refund a review.
5. Advance the original branch by fast-forward only after checking the saved
   target. Confirm the new head, both parents and the post-update source.
   Resume the scoped worker on #433 alone. Require fresh CI, a new independent
   approval and the matching green review gate before automated merge.
   Leave Render approval to its owner. Any mismatch holds the transition.
   Regular pickup requires separate qualification on the new controller.

### Lifecycle reservations when the worker has not started

The v3 recovery fixture distinguishes a reserved stage from a dispatch that
may have reached GitHub. The controller can record an `unsent` disposition only
while the same reservation has neither a durable send marker nor a bound run.
That ledger write records the reason and releases the slot together. Previously
recorded runner and token usage and the original lifecycle allowance are
preserved. An unused review allocation returns to the same lifecycle.

A new protected controller revision lets a still-eligible ticket return to
selection. Verified changes to the source issue place it in `held-evidence`.
Unavailable issue evidence keeps it queued for a later trusted read. Owner stop
cancels known active runs first and then resolves definitely unsent claims.
After a lost dispatch response, owner stop can use a bounded GitHub run list
to locate a candidate. Cancellation requires a fresh read of the exact attempt
and matching durable dispatch intent. Empty, incomplete or ambiguous listings
keep the reservation held.

A stopped triage attempt can release its slot after the controller verifies the
approved read-only workflow and the complete terminal job roster. The receipt
records the measured runner time and `OWNER_STOP` while preserving the triage
phase. Owner resume keeps the original allowance. Attempts with unverified
timing or possible side effects remain held. These paths were exercised with
synthetic GitHub metadata. The live factory has yet to adopt them.

### Claude subscription quota waits

After exact terminal timing and a protected failed-stage receipt, a trusted
included-Claude quota event can record the ticket's wait and the shared model
pause in the same ledger write. The receipt exposes only the quota scope and
a supported reset time. The current code and review tests exercise this with
a mocked subscription stream and synthetic GitHub metadata.

At a recorded reset time the same lifecycle phase can request another stage
grant from its remaining runner-time allowance. A reset that cannot be verified
keeps Claude stages waiting and permits model-free work to proceed.

For a v3 ledger, the repository owner can confirm the same subscription has
included capacity and record a manual clearance. Use the existing GitHub
owner credential and preview the current scope and wait ID.

```shell
node scripts/factory/provider-resume.cjs
node scripts/factory/provider-resume.cjs --scope SCOPE --wait WAIT_ID --execute
```

An unknown wait is cleared only when the scope and wait ID still match. The
ticket returns to its original phase and remaining allowance. The ledger records
who approved the change and retains the original pause receipt. A known reset
follows its own clock and a durable owner stop takes precedence. The normal
queue and zero-cost checks govern the next execution.

A code quota release can carry a digest-verified checkpoint reference from
the exact terminal model job. The same ledger write records the reference
and quota wait. After a known reset or owner clearance, normal admission
binds that reference to the next code grant. That grant can restore the
scanned patch into a clean checkout at the accepted base and start a fresh
Claude session. Missing or invalid retained bytes permit the same stage to
replay from a clean base. If a write started and then failed, the checkout
is held for disposal. Independent review never receives the checkpoint.

The local fixture uses retained bytes copied between disposable runner
directories and a clean Git checkout. Hosted artifact retention, the
identity of the destination model job, and active cancellation during
checkpoint recovery still require acceptance. Automatic provider-capacity
verification remains open.

If GitHub accepts a factory publication but its reply is lost, the
completion controller reads the existing branch, candidate commit and PR.
Recovery requires the original settled code grant, successful terminal
jobs, the accepted issue and the exact PR author and repository.
It records the PR number and retains the original failed observer
outcome. The ticket moves to native CI on its existing allowance. An
unverified or branch-only publication stays held. The recovery path
performs no branch or PR writes, and a concurrent owner stop takes
precedence over release. The hosted publication handoff still requires
acceptance.

If GitHub accepted a squash but its reply was lost, the completion
controller reads the exact closed PR, merge actor, recorded squash
parent and current `main`. It verifies the approved CI workflow and
uses the existing release allowance for that squash SHA. The ticket
releases the repair slot and waits for native main CI. The exact bound
run and its latest settled successful attempt must still match current
main before the ticket can wait for the named human approval. Either
completion order is handled by the local controller. A missing merge,
unproven or superseded release, failed CI, new rerun or durable stop
can hold the transition. The controller does not resend the squash or
start deployment during recovery.

When the early native CI events are missed, the completed event can
account for the original grant if GitHub proves the admission step
failed and both heavyweight jobs were skipped without a runner. The
controller charges measured admission and verification time. It leaves
unknown timing or an overrun held. The same rule can recover a main
push backed by the exact squash reservation.

An eligible full rerun can also reconcile its exact earlier attempt
if the completed event was missed. It must reserve time from the
original allowance before the pre-job gate opens. A late receipt can
never turn a failed run green. A rerun without sufficient runner
time or a verified earlier attempt stays held. These recovery paths
are verified locally. Hosted event delivery, scheduled reconciliation of
missed CI events, and supervision accounting for runs without a reservation
remain open.

The protected completion controller can use a classified failure from
the independent observer once runner timing and side effects are
settled. The first failure with new deterministic evidence can queue
the same phase after a delay. A repeat with the same accepted criteria,
head, workflow and evidence is held with NO_PROGRESS. Temporary
infrastructure failures can back off without erasing the last
deterministic failure. Delays follow the existing ten-minute cadence
with jitter. Each retry requires enough time in the existing lifecycle
allowance. A held ticket releases the worker so the queue can take
another admitted issue.

The typed observer input and queue behavior were exercised with local
fixtures. The hosted code and review observers still need to emit the
classified evidence. A coarse failed outcome alone remains held. A
parked NO_PROGRESS ticket needs fresh authorized evidence to resume.

## Version 3 pickup supervision

The native schedule and the authenticated timer request compete for one pickup
check per ten-minute window. The check records whether it selected work,
found an idle queue, or held. If a verified worker completion frees the slot,
the controller can check again in the same window. A completion at the window
boundary is evaluated in the window where the controller observes it. The
latest three windows are indexed in the ledger. A completed receipt is also
stored as a separate ledger file keyed by the controller run ID.

The local ledger reader exposes this as readSupervisionHealth. It reports
unknown before the first expected window closes, delayed after one missed
closed window, and degraded after two consecutive misses. An unfinished
receipt counts as a miss once its window closes. A completed hold proves the
controller checked the queue and reports the hold reason. A healthy check
alone does not show that an eligible ticket ran or that Claude had capacity.

The staged workflows invoke the version 3 controller from the native
schedule and the authenticated owner timer. A separate job settles the exact
terminal worker. Follow-on pickup verifies the durable slot-release record
before it checks the queue. The controller and these entry points have local
fixture coverage. Live default-branch delivery, the Workers Free installation,
and observation with the PC off still require verification. A timer-shaped
GitHub receipt proves the owner-authorized request matched the window.
Correlate it with the Worker log to verify the delivery source.

## Remaining scheduled acceptance and course handover

- Recheck the paused readiness and zero-extra-usage account/provider controls;
  ensure failed-run and production-approval notifications reach the owner.
- Obtain explicit authorization for a 12–24-hour scheduled observation. Record
  PC shutdown/startup in Europe/Bucharest time and identify actual `schedule`
  events, eligible pickup, tests, review, protected merge and retained limits.
- Approve production changes only through the named gate; verify the deployed
  release and incident retirement where applicable. Do not weaken checks to make
  a trial pass. Leave continuous operation enabled only after authorized sign-off.
- Prepare the M1 narrated video (up to ten minutes), one A4 PDF and human log for
  1 December 2026, 23:59 campus time. Show evidence/timecodes and every material
  human action, including setup interventions and approval decisions. Audit the
  available failing/passing test evidence before claiming complete course proof.

No extended scheduled observation, final billing audit, video or PDF completion
is claimed by this guide.

The opt-in proactive testing execution foundation is documented in [Discovery](DISCOVERY.md). Preparing its code does not enable sweeps or publish findings.
