# Continuous Zero-Additional-Cost Factory Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Execution authorized by the owner on 29 November 2026, sequentially in this chat with independent review. Account changes, production approval, destructive operations and additional spending remain separately gated; additional spending is forbidden.

**Goal:** Make this factory continuously supervised, able to detect and queue covered bugs, recover work within one lifecycle resource allowance, propose weekly features, and ship through the existing protected human production gate with USD 0 additional charges.

**Architecture:** Extend the existing trusted CommonJS controllers and GitHub workflows with ledger schema 3, durable stage grants and cumulative usage receipts. Keep one worker slot, subscription-only Claude execution, the React/Express/PostgreSQL app, independent review and native CI. Add sanitized app observations and a free external pickup timer; introduce no paid orchestration platform.

**Tech Stack:** Node 22.20.0, Yarn Classic 1.22.22, CommonJS and `node:test` for controllers; existing React/TypeScript, Express, PostgreSQL, Cypress and GitHub Actions; existing Claude Pro through the official Claude Code subscription runtime.

**Spec:** [Factory target state specification](../specs/2026-11-29-factory-target-state.md). Read it with this plan. Date: **29 November 2026, Europe/Bucharest**. Investigated repository: [haideearus/cypress-realworld-app](https://github.com/haideearus/cypress-realworld-app), pinned baseline `92c77a92785b80e1f0da750496e64df1d3b70f55`. A final read found main at `a53f68c36750e77add579e62426e7bf87d55a4d7` after PR #334, changing only seed utilities and their regression test. The factory design remains anchored to the inspected baseline. Recheck the actual branch and pending operations before execution.

## Global Constraints

- Incremental monetary allowance is exactly **USD 0**. The existing Claude Pro subscription is allowed; paid APIs, extra usage, credits, reload, paid fallback, larger runners and upgrades are forbidden.
- One processing slot. An awaiting-deployment ticket can release that slot while its lifecycle remains open.
- One run is the entire accepted lifecycle of a ticket or genuine action. Workflow attempts, retries, review, provider reset, reopen and midnight do not refill it.
- The hard lifecycle quota is the sum of runner milliseconds across jobs. Track fresh input, output, cache-read and cache-write tokens as observations with explicit coverage. API-equivalent dollars are informational.
- P04 needs a measured runner-time profile before activation. A missing profile holds work.
- Remove daily ticket and coding/review/retry/session counts as admission quotas only after resource enforcement and all-lane parity pass. Keep technical bounds, source checks, watchdogs and product-scope limits.
- Keep protected `main`, exact-head checks, failing-before/passing-after proof, a fresh independent reviewer, named `haideearus` production approval, secret scanning and disposable test data.
- No raw prompts, stack traces, sessions, personal data, secrets or billing details in public receipts or telemetry. Never reseed production or run destructive tests on its database.
- Candidate code cannot supply the trusted runner or collector and cannot obtain model-controller write credentials, deployment hooks or the intake collector secret.
- Every harness change needs a dedicated maintenance issue and independently reviewed focused PR. This document creates none and changes no repository/account/production setting.

## Review Focus

1. Old deployment approval arriving after migration must never invoke an obsolete hook: P02 and P14 require terminal legacy-job evidence, not just a new schema or cancellation request.
2. Native parallel CI, cancellation and reruns must reserve/debit once before heavy work: P05 tests event races, identity binding and missing job usage.
3. Issue edits, reopened/recreated reports and legacy count grants must preserve the root balance: P02, P04 and P09 reject accidental new allowance.
4. Quota interruption on a fresh runner must restore only scanned exact-base evidence; an unknown reset stays unknown: P03 and P07 test checkpoint validation and trusted resume signals.
5. A newer release containing and then reverting an earlier repair must not close the earlier ticket: P14 requires a passing named behavioral witness on the actually approved live release.

---

## 1. Execution order and stage gates

The order is based on dependencies, not a promised delivery date. Finish one reviewable task before merging its dependent change. The app reporting work can be developed after its stated dependencies while the scheduler work is reviewed; cutover still has one coordinated gate.

| Stage                                 | Tasks   | Working result                                           | Exit gate                                                 |
| ------------------------------------- | ------- | -------------------------------------------------------- | --------------------------------------------------------- |
| 0. Establish the baseline             | P00     | Current evidence, accounts and rollback inventory        | Known settings/gaps; nothing silently assumed             |
| 1. Enforce zero additional cost       | P01     | All lanes reject paid paths                              | Negative tests and account-control evidence               |
| 2. Account for a whole lifecycle      | P02–P04 | Durable identity, measured usage, selected envelopes     | Migration rehearsal, runtime capability, concrete profile |
| 3. Run durable stages                 | P05–P07 | CI admission, queued execution, safe continuation        | Native CI provenance, crash/quota/race tests              |
| 4. Keep supervision alive             | P08     | Events plus observed free timer and health               | Lost event and missed-tick evidence                       |
| 5. Make every lane consistent         | P09–P10 | Recoverable weekly planning, dependency/discovery parity | No old count gate in any live lane                        |
| 6. Report and detect app bugs         | P11–P12 | Owner reporting, sanitized observations, verified intake | Busy queue demonstration; no untrusted AI trigger         |
| 7. Explain what is happening          | P13     | Live workboard and explicit hold reasons                 | Accurate sanitized snapshot, stale-data behavior          |
| 8. Complete releases and incidents    | P14     | Safe supersession and proof-based closure                | Approval races, coverage and monitoring tests             |
| 9. Retain history within free storage | P15     | Verified archives and bounded live indices               | Replays cannot recreate old allowance                     |
| 10. Prove the complete system         | P16     | Recorded fault matrix and recovery evidence              | All critical acceptance cases pass                        |
| 11. Activate and hand over            | P17     | Controlled cutover, PC-off observation, course evidence  | No unresolved critical gate; honest remaining gaps        |

**Critical path:** P00 → P01 → P02 → P03/P04 → P05/P06/P07 → P08/P09/P10 → P14/P15 → P16 → P17. P11/P12/P13 join before P16. Dependency lists inside tasks are authoritative.

**Do first:** establish account controls and settle existing operations. Do not first remove `20/day`, `--max-turns 1` or session counters: that would create an unmetered interval.

**Rollback policy:** before ledger migration, disable new behavior and keep the existing gates. After schema 3 is written, use compatible code and the durable stop; never downgrade state, drop usage or revive legacy deployments. After an ambiguous external side effect, reconcile its receipt before retrying. App telemetry can be disabled independently; its database table is retained until the data migration is reviewed.

### Three flows to preserve

```mermaid
flowchart LR
  A[Owner report or covered observation] --> B[Trusted verification]
  B --> C[Durable ready queue]
  C --> D{Worker slot free?}
  D -- No --> C
  D -- Yes --> E[Same-root code / CI / fresh review]
  E --> F[Protected merge]
  F --> G[Release coverage and named approval]
  F --> C
  G --> H[Exact live proof and completion]
```

```mermaid
flowchart LR
  A[Stage requested] --> B[Check stop / identity / evidence]
  B --> C[Reserve remaining lifecycle resources]
  C --> D[Execute included-only stage]
  D --> E[Settle trusted usage once]
  E --> F{Outcome}
  F --> G[Continue next stage on same balance]
  F --> H[Provider wait / held evidence / no progress]
  H --> I[Trusted recovery signal]
  I --> B
```

```mermaid
flowchart LR
  A[Repository events] --> C[Trusted pickup controller]
  B[Free timer plus native fallback] --> C
  C --> D[Deduplicated selection and health receipt]
  D --> E[Grant one eligible stage]
  D --> F[Public sanitized status]
  F --> G[App workboard with observed time]
```

The return from merge to the queue releases processing, not the requirement to prove deployment. A held lifecycle retains consumption; recovery never creates a new allowance.

## 2. Evidence driving the work

- The weekly planner failure was concrete: [run 46051615526, model job 140684265811](https://github.com/haideearus/cypress-realworld-app/actions/runs/46051615526/job/140684265811) reported successful output after **two turns** against a configured maximum of **one**. `scripts/factory/feature-planner.cjs` hardcodes that cap, and failure consumed the week's planning reservation. P09 fixes the invocation and recovery contracts together.
- `scripts/factory/policy.cjs` currently contains 20/day, coding/review/retry counts and turn/time controls; `scripts/factory/ticket-ai-budget.cjs` adds session counts, and `.github/workflows/factory-automatic.yml` has a five-cycle loop. P04/P06/P10 replace business-count gates without discarding protection.
- The current ledger writer in `scripts/factory/github.cjs` writes only `state.json`; adding lifecycle files without preserving the parent tree would delete them on the next write. P02 fixes the writer before introducing those files.
- Native `.github/workflows/factory-ci.yml` starts parallel jobs on PR/push; explicit dispatched checks already exist. P05 must preserve real native evidence while eliminating duplicate work.
- [Issue #333](https://github.com/haideearus/cypress-realworld-app/issues/333#issuecomment-7257598975) is an already reported request-decline balance fault. Use it as existing intake evidence, never create another issue for the same scope. Reproduce on the then-current main before using it as a live demonstration.
- Earlier observations showed old deployment candidates waiting and delayed native schedules. They are evidence for P08/P14, not claims about their state at future execution time.

The supplied **The-Software-Factory.pdf** and **M1-One-Ticket-To-Production (1).pdf** supply course requirements. The changes requested in this conversation supply the new product/quota requirements. They are distinguished in P17; the PDFs are not authority to enable spending or bypass the retained production gate.

## 3. File and interface map

All paths below are repository-relative. **Create** means a proposed file, not an existing feature. Existing files named in task lists were inspected or appear in the repository tree. Keep modules small and use the existing API/CAS patterns.

| Area            | New files and responsibility                                                                                                                                                              | Existing integration                                                                                                                      |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Cost            | `scripts/factory/cost-guard.cjs`: validate effective credential/service policy                                                                                                            | `scripts/factory/policy.cjs`, `scripts/factory/worker.cjs`, `scripts/factory/discovery-worker.cjs`, `scripts/factory/feature-planner.cjs` |
| State           | `scripts/factory/lifecycle-contract.cjs`, `scripts/factory/lifecycle-store.cjs`, `scripts/factory/lifecycle-migrate.cjs`: schema, atomic records and migration                            | `scripts/factory/github.cjs`, `scripts/factory/active-tickets.cjs`, `scripts/factory/metadata-store.cjs`                                  |
| Metering        | `scripts/factory/model-runtime.cjs`, `scripts/factory/usage-receipts.cjs`, `scripts/factory/checkpoint.cjs`; separate `scripts/factory/runtime-tools/package.json` and lock               | Worker and planner invocations                                                                                                            |
| Resources       | `scripts/factory/resource-policy.cjs`, `scripts/factory/resource-calibrate.cjs`, `scripts/factory/resource-profiles.json`                                                                 | `scripts/factory/policy.cjs`, `scripts/factory/ticket-ai-budget.cjs`                                                                      |
| CI              | `ci-admission.cjs`; `.github/workflows/factory-ci-admission.yml`                                                                                                                          | Native `factory-ci.yml`, `scripts/factory/merge.cjs`, `scripts/factory/app-checks-budget.cjs`                                             |
| Stages          | `scripts/factory/lifecycle-engine.cjs`, `scripts/factory/lifecycle-recovery.cjs`                                                                                                          | `scripts/factory/controller.cjs`, `scripts/factory/wake-controller.cjs`, `scripts/factory/worker.cjs`, automatic workflow                 |
| Pickup          | `supervision-health.cjs`                                                                                                                                                                  | Wake/timer modules and existing Cloudflare worker                                                                                         |
| App intake      | `backend/factory-observations.ts`, `backend/factory-observation-routes.ts`, `src/components/ReportProblem.tsx`, `src/components/FactoryWorkboard.tsx`, `src/utils/factoryObservations.ts` | `backend/app.ts`, authenticated app shell                                                                                                 |
| Trusted intake  | `observation-intake.cjs`; `.github/workflows/factory-observation-intake.yml`                                                                                                              | Functional discovery and trusted-origin publication                                                                                       |
| Visibility      | `scripts/factory/status-snapshot.cjs`, `status-contract.cjs`                                                                                                                              | `factory/activity` publication, app workboard                                                                                             |
| Delivery        | `release-coverage.cjs`, `scripts/factory/deploy-reconcile.cjs`                                                                                                                            | Deploy workflow, ticket closure and monitor state                                                                                         |
| Retention/proof | `lifecycle-archive.cjs`, `acceptance-matrix.cjs`                                                                                                                                          | Metadata writer, operations/runbooks                                                                                                      |

Contracts `Lifecycle`, `UsageReceipt`, `Resources`, `Identity`, `Phase` and `Status` are defined in the companion spec. `Decision` throughout this plan means `{ok:boolean, reason:string|null, nextEligibleAt:string|null, lifecycleId:string|null}`. An API call failure returns a typed held outcome or throws a classified internal error; it never silently means zero usage/success.

**Trusted state layout on `factory/state`:** `state.json` (schema 3 and compact indices), `lifecycles/<id>.json`, `receipts/<id>/<eventDigest>.json`, `release-coverage/<sha>.json`, `archives/<digest>.json`, plus hash references. IDs are validated safe path components. One tree commit contains each logical mutation. Do not put model transcripts in this branch.

## 4. Common implementation and verification protocol

At execution time, use a suitable checkout/worktree, read the then-current `AGENTS.md`, record the exact main SHA, and copy this plan/spec into `docs/superpowers/plans/2026-11-29-factory-implementation-plan.md` and `docs/superpowers/specs/2026-11-29-factory-target-state.md`. A new worktree, if needed, must use the app's worktree tool.

Set up the repository's Node/Yarn versions and frozen dependencies. Before `yarn test:factory`, run this once from `scripts/factory/dependency-tools`:

```powershell
npm ci --ignore-scripts --no-audit --fund=false
```

For each behavior task below: retain the named failing result, implement only that task, retain the passing result, run `yarn test:factory` for controller/workflow changes, and run the app commands specified for app changes. Add the exact listed files, make the listed focused commit, and obtain a fresh independent reviewer plus required exact-head CI before merge. No paid live model call is needed for unit/contract tests. Do not create tests that merely assert a chosen constant exists.

App validation, as applicable:

```powershell
yarn types
yarn lint
yarn test:unit:ci
yarn build:production
yarn test:production
yarn test:production:browser
```

Use only a disposable `TEST_DATABASE_URL` whose database name ends `_test`; production tests drop tables. Browser tests require the documented local TLS/OpenSSL setup. Run the existing relevant Cypress specs after `yarn build:ci` and a separate running `yarn start:ci`. Keep full CI green; do not invent replacement checks or weaken branch protection.

Synthetic token/runner numbers in tests are **test inputs**, not proposed production quotas. Every test snippet below specifies assertions; construct its fixtures inside the named test file with the defined input/output contracts.

---

## Stage 0 — Establish the baseline

### Task 1: P00 - Capture current state, controls and cutover inventory

**Depends on:** none. **Implements:** F06, F10, F12, F15.

**Create:** `docs/factory/BASELINE-2026-11-29.md`, `docs/factory/ZERO-EXTRA-COST.md`, `docs/factory/CUTOVER.md`. **Modify:** `docs/factory/OPERATIONS.md`. No behavior test is needed for this documentation-only task.

**Interfaces:** consumes read-only GitHub refs/runs/PRs/issues, account settings and course PDFs; produces a dated evidence index with `observedAt`, exact refs, native run/attempt IDs, settings proof locations, unresolved gaps and owner actions. Private settings remain private; repository docs link only sanitized status.

- [x] Record current main, `factory/state`, monitor/feature registries, stop state, active workers, grants, pending merge intents, every waiting/in-flight deploy and every existing hook intent. Revalidate #333 and the November planner without changing their state.
- [x] Verify current Claude authentication/account route and usage credits disabled; verify GitHub runner/storage, Render, Neon and optional Cloudflare free plan/overage behavior. A budget alert alone is not a hard stop. Record each control as verified, unknown or failed. Missing owner-only evidence is an explicit activation gate.
- [x] Record current branch/environment protection and named reviewer, webhook/timer installation proof, secret names only, observed timer receipts, and current schema readers. Document a safe terminal/reconcile procedure for every legacy deploy; schema 3 cannot stop a legacy job that never reads it.
- [x] Separate course-mandated controls from requested changes and evidence gaps. Preserve the existing human intervention log; record setup work honestly.
- [x] Commit only sanitized documents: `docs: record factory baseline and zero-cost activation gates`. Exit with a reviewable inventory, never an assumption that the factory is already continuously operating.

## Stage 1 — Enforce zero additional cost

### Task 2: P01 - Centralize and prove the subscription-only boundary

**Depends on:** P00. **Implements:** F06.

**Create:** `scripts/factory/cost-guard.cjs`, `scripts/tests/factory-cost-guard.test.cjs`. **Modify:** `scripts/factory/policy.cjs`, `scripts/factory/worker.cjs`, `scripts/factory/discovery-worker.cjs`, `scripts/factory/feature-planner.cjs`, `.github/actions/factory-control/action.yml`, `docs/factory/ZERO-EXTRA-COST.md`.

**Interfaces:** `assertZeroCostConfig({env,services,requiresModel}): {policyDigest:string,verified:boolean}`. It reuses and extends `assertSubscriptionEnv`; it rejects existing forbidden API credentials/routes and unverified paid-capable options before constructing a provider or dispatching heavy work. `services` is a validated sanitized configuration receipt, never arbitrary candidate input.

- [x] Add named cases `oauth_only_is_allowed`, `every_forbidden_provider_variable_fails`, `credits_or_paid_runner_fails`, `unknown_service_control_holds`, `positive_estimated_cost_is_not_actual_bill`. Assertions include:

```javascript
assert.throws(() => assertZeroCostConfig(apiKeyFixture), /PAID_PATH_FORBIDDEN/);
assert.throws(() => assertZeroCostConfig(unknownHostingFixture), /HOLD_COST_CONFIGURATION/);
assert.equal(assertZeroCostConfig(verifiedOAuthFixture).verified, true);
assert.equal(providerFactoryCallsAfterRejectedConfig, 0);
```

- [x] Run `node --test scripts/tests/factory-cost-guard.test.cjs`; retain RED caused by the missing/rejected behavior.
- [x] Implement the guard and call it in every model entry point. Preserve the existing forbidden-env list including alternate hosts, key helpers, Bedrock/Vertex/Foundry/federation paths. Allow no fallback provider. Link immutable account-control evidence by digest and observed date; configuration drift invalidates unattended eligibility.
- [x] Rerun that command and `yarn test:factory`; expect PASS and no network/model calls in fixtures. Review the effective workflow environment, not just default variables.
- [x] Commit `feat(factory): enforce zero additional cost across execution lanes`. Rollback is to hold model work, never to allow an API-key fallback.

## Stage 2 — Account for a whole lifecycle

### Task 3: P02 - Introduce atomic schema 3 and immutable lifecycle roots

**Depends on:** P01. **Implements:** F02, F03, F12.

**Create:** `scripts/factory/lifecycle-contract.cjs`, `scripts/factory/lifecycle-store.cjs`, `scripts/factory/lifecycle-migrate.cjs`; `scripts/tests/factory-lifecycle-store.test.cjs`, `scripts/tests/factory-lifecycle-migrate.test.cjs`. **Modify:** `scripts/factory/github.cjs`, `scripts/factory/active-tickets.cjs`, `scripts/factory/metadata-store.cjs`; `scripts/tests/factory-github.test.cjs`; `docs/factory/CUTOVER.md`.

**Interfaces:** `validateLifecycle(value):Lifecycle`; `mutateLifecycle({expectedRef,id,mutationId}, fn):Promise<{ref,lifecycle}>`; `resolveRoot({sourceKey,criteriaHash,relatedRoots}):{id,amendmentRequired}`; `migrateV3({expectedRef,inventory,legacyUsage,dryRun}):MigrationReport`. All functions validate safe IDs and integer resources. CAS conflict reloads/re-evaluates; it does not repeat an external effect.

- [x] Add cases `parent_tree_files_survive`, `concurrent_grants_have_one_winner`, `same_mutation_is_idempotent`, `issue_edit_does_not_refill`, `unsettled_worker_or_deploy_blocks_migration`, `old_reader_rejects_v3`. Assertions:

```javascript
assert.equal(treeAfterSecondWrite["lifecycles/root-a.json"], firstLifecycleBlob);
assert.equal(successfulConflictingReservations.length, 1);
assert.equal(afterBodyEdit.id, beforeBodyEdit.id);
assert.deepEqual(afterBodyEdit.consumed, beforeBodyEdit.consumed);
assert.equal(migrationWithWaitingLegacyDeploy.reason, "LEGACY_DEPLOY_UNSETTLED");
assert.throws(() => legacyV2Reader(schema3Fixture), /schema|version/i);
```

- [x] Run `node --test scripts/tests/factory-lifecycle-store.test.cjs scripts/tests/factory-lifecycle-migrate.test.cjs scripts/tests/factory-github.test.cjs`; retain RED.
- [x] Preserve `base_tree` and write root/records/receipts in one commit. Add dual readers, v3-only new writers behind disabled mode, one-slot validation and immutable source roots. Criteria edits create audited amendments; same-scope recreated issues link roots. Migration imports historical usage/unknown allocations and never grants a free replacement allowance. Require stopped admissions, terminal active legacy parents and terminal/reconciled legacy deployments at the expected ref.
- [x] Rerun focused tests and `yarn test:factory`. Rehearse migration and interrupted/repeated migration on a fixture branch; verify hashes, all retained files, no active orphan and no changed consumed totals. Do not migrate live state yet.
- [x] Commit `feat(factory): add atomic lifecycle ledger v3 and migration rehearsal`. Before live migration, roll back disabled code; after migration, stop and forward-fix with v3-compatible code.

### Task 4: P03 - Meter the actual subscription runtime and preserve checkpoints

**Execution status:** Runner-time watchdog and token observation policy implemented and independently reviewed locally. The protected workflow still needs included-only capability evidence before activation.

**Depends on:** P01, P02. **Implements:** F03, F05, F06, F09.

**Create:** `scripts/factory/model-runtime.cjs`, `scripts/factory/usage-receipts.cjs`, `scripts/factory/checkpoint.cjs`, `scripts/factory/runtime-tools/package.json`, `scripts/factory/runtime-tools/package-lock.json`; tests `scripts/tests/factory-model-runtime.test.cjs`, `scripts/tests/factory-usage-receipts.test.cjs`, `scripts/tests/factory-checkpoint.test.cjs`. **Modify:** `scripts/factory/worker.cjs`, `scripts/factory/discovery-worker.cjs`, `scripts/factory/feature-planner.cjs`, `scripts/factory/diagnostics.cjs`; model steps in `.github/workflows/factory-model.yml`, `.github/workflows/factory-discovery.yml`, `.github/workflows/factory-features.yml`, and their orchestration in `.github/workflows/factory-automatic.yml`.

**Interfaces:** `runIncludedStage({grant,role,prompt,toolPolicy,checkpoint,onReceipt,signal}):Promise<StageOutcome>`; `normalizeUsage({event,scope,seen}):{delta:Partial<Resources>,complete:boolean,eventId:string}`; `saveCheckpoint({grant,base,head,patch,testEvidence,results}):CheckpointRef`; `restoreCheckpoint({ref,expected,cleanCheckout}):RestoreResult`.

- [x] Add `cumulative_and_duplicate_events_settle_once`, `cache_and_auxiliary_usage_are_included`, `interruption_retains_unknown_usage`, `checkpoint_wrong_base_or_digest_rejected`, `review_never_receives_coder_session`:

```javascript
assert.equal(totalAfterDuplicateFinal.inputTokens, totalBeforeDuplicateFinal.inputTokens);
assert.equal(auxiliaryReceipt.lifecycleId, mainReceipt.lifecycleId);
assert.equal(interrupted.complete, false);
assert.equal(restoreWrongBase.ok, false);
assert.equal(reviewInvocation.checkpoint, null);
assert.equal(reviewInvocation.resumeSessionId, undefined);
```

- [x] Run `node --test scripts/tests/factory-model-runtime.test.cjs scripts/tests/factory-usage-receipts.test.cjs scripts/tests/factory-checkpoint.test.cjs`; retain RED.
- [x] Pin official runtime SDK `0.3.322` in its own trusted lock, using the inspected action lock as the initial integrity reference; verify its actual supported subscription route before use. Stream sanitized usage to the trusted parent, distinguish cumulative/delta scopes, include all models/cache and retain incomplete allocations. Save scanned exact-base patch/test/structured artifacts without prompts. Restore only matching trusted artifacts on a clean runner; otherwise replay the last durable stage on the same balance. Keep model tools/credential isolation at least as restrictive as the existing action.
- [ ] Pass fixture tests, full factory tests and a separately authorized included-only capability probe. Record token observation coverage, actual runner deadline and cleanup, stop latency, artifact recovery and reset signals. Keep the replacement held until runner containment and the included authentication route are verified. Report unknown tokens as unknown.
- [x] Commit `feat(factory): meter included runtime and trusted resumable checkpoints`. Retain the previous action behind old mode until capability parity passes; never use a general Messages API client as fallback.

### Task 5: P04 - Build measured lifecycle envelopes and remove ambiguity

**Depends on:** P02, P03. **Implements:** F03, F04, F05, F12.

**Execution status:** The reservation, settlement and token journal are implemented and independently reviewed locally. Complete calibration evidence and an installed production profile are pending.

**Create:** `scripts/factory/resource-policy.cjs`, `scripts/factory/resource-calibrate.cjs`, `scripts/factory/resource-profiles.json`; `scripts/tests/factory-resource-policy.test.cjs`, `scripts/tests/factory-resource-calibrate.test.cjs`; `docs/factory/RESOURCE-POLICY.md`. **Modify:** `scripts/factory/policy.cjs`, `scripts/factory/ticket-ai-budget.cjs` and their existing tests. Old-mode compatibility remains until P17.

**Interfaces:** `available(lifecycle, phase):number`; `reserveStage({lifecycle, phase, grantId, identity}):{decision, lifecycle, grant}`; `bindRunnerGrant(lifecycle, grantId, run):Lifecycle`; `settleGrant({lifecycle, grantId, terminalEvidence}):Settlement; recordTokenReceipts({lifecycle, grantId, receipts}):Lifecycle`; `calibrate({lifecycles, runtimeCapability, serviceAllowances}):CandidateReport`.

- [x] Add fixture coverage for summed parallel job bounds, protected review, retries on the same balance, unknown runner time, receipt replay, resource overruns and empty profiles.
- [x] Run the focused fixture tests with the failures preserved before the implementation changes.
- [x] Implement runner-time reservations and terminal settlement, with reported token counters tracked separately. Add the coverage report for verified historical runner data.
- [ ] Collect complete action histories and prove the actual workflow bounds, standard public runner eligibility and P03 cleanup support. Install measured profiles and preserve the immutable profile digest on each root. An incomplete sample does not supply a number.
- [ ] Verify the full suite, independent review, and protected integration before any active quota replacement.

## Stage 3 — Run durable stages

### Task 6: P05 - Reserve native CI and settle parallel/cancelled jobs once

**Depends on:** P02, P04. **Implements:** F03, F09, F12.

**Execution status:** The opt-in native gate, publisher/merge reservation adapters, owner stop and local controller integration tests are implemented and independently reviewed. The isolated public canary proved pre-job denial, partial reruns and a cancellation sample. Live default-branch delivery, bootstrap supervision accounting and the V3 review gate remain cutover prerequisites. The live ledger is still version 1.

**Create:** `scripts/factory/ci-admission.cjs`, `.github/workflows/factory-ci-admission.yml`, `scripts/tests/factory-ci-admission.test.cjs`. **Modify:** `.github/workflows/factory-ci.yml`, `scripts/factory/merge.cjs`, `scripts/factory/worker.cjs`, `scripts/factory/app-checks-budget.cjs`; existing `scripts/tests/factory-ci-quota.test.cjs`.

**Interfaces:** `reserveExpectedCI({rootId,event,head,workflowSha,jobBounds}):ExpectedCI`; `bindNativeCI({expected,run,attempt}):Decision`; `readTerminalCI({api,lifecycle,grantId,provenance}):Decision`. Identity includes native event, PR/head, trusted workflow, run, attempt and job IDs. PR CI charges its ticket; main CI charges `release:<sha>`; human PR checks charge their admitted check action.

- [ ] Add `publication_reserved_before_event`, `native_and_dispatch_race_does_not_duplicate`, `parallel_jobs_are_summed`, `cancelled_attempt_is_charged`, `missing_duration_retains_reservation`, `human_push_without_allocation_never_starts_heavy_jobs`, `dispatched_check_cannot_replace_native_pr_proof`:

```javascript
assert.equal(heavyJobStartsBeforeGrant, 0);
assert.equal(uniqueCIExecutionsForExpectedIdentity, 1);
assert.equal(settled.runnerMs, appJobMs + imageJobMs + verifyJobMs);
assert.equal(cancelledUnknown.settled, false);
assert.equal(fakeNativeFromDispatch.ok, false);
```

- [ ] Run `node --test scripts/tests/factory-ci-admission.test.cjs scripts/tests/factory-ci-quota.test.cjs`; retain RED.
- [ ] Add a trusted default-branch `workflow_run` admission controller for `requested`, `in_progress` and `completed` with exact workflow/repository/actor checks and no candidate checkout. Native CI gains a read-only admission job; heavy parallel jobs require its valid exact-run grant. Factory publication/merge reserves before writing; the admission controller binds the resulting native run. Independent human events admit a separate action or hold. Bootstrap/control time uses the preselected supervision envelope. Reruns need a fresh grant against the same balance because GitHub omits `requested` for them; `in_progress` and periodic reconciliation handle that path. Existing native `verify` still requires every substantive job and cannot pass on skipped/no-grant work. In v3, reuse the native receipt instead of unconditional duplicate explicit CI. Preserve existing native check provenance in `scripts/factory/merge.cjs`.
- [ ] Pass tests and full factory CI. Prove the `workflow_run` events' actual timing/identity, including reruns (GitHub does not emit `requested` on rerun) and the read-only grant lookup on an isolated test PR; if that event is unavailable/delayed, hold heavy jobs until admitted and expose the hold. Sum all parallel/cancelled job elapsed time, retain unknown reservations, and bind manual reruns to the same action. The native CI grant must cover maximum watchdog job allocations before work starts.
- [ ] Commit `feat(factory): admit and account native CI before heavy jobs`. Rollback disables new admission mode together with its callers; never accept skipped native checks as green.

### Task 7: P06 - Replace cycle loops with a durable stage graph

**Depends on:** P02, P04, P05. **Implements:** F02, F03, F04, F09.

**Create:** `scripts/factory/lifecycle-engine.cjs`, `scripts/tests/factory-lifecycle-engine.test.cjs`. **Modify:** `scripts/factory/controller.cjs`, `scripts/factory/wake-controller.cjs`, `scripts/factory/worker.cjs`, `scripts/factory/active-tickets.cjs`, `scripts/factory/automation.cjs`, `.github/workflows/factory-automatic.yml`.

**Interfaces:** `selectNextStage({state,now,queue,policy}):StageSelection`; `claimStage({selection,expectedRef}):Grant`; `completeStage({grant,outcome,evidence}):Transition`; `releaseSlot({grant,terminalWorkerEvidence}):Decision`. Graph edges: triage → code → CI → fresh review → protected merge → await approval → verify live → complete. Changed code/head invalidates downstream proof and returns to the required earlier stage within the same envelope.

- [ ] Add `one_slot_under_simultaneous_wakes`, `busy_report_stays_queued`, `release_selects_next_without_new_owner_dispatch`, `expired_lease_does_not_free_live_worker`, `head_change_requires_new_review_and_ci`, `fifth_cycle_is_not_business_limit`:

```javascript
assert.equal(activeProcessingOwners.length, 1);
assert.equal(reportWhileBusy.status, "queued");
assert.equal(nextAfterVerifiedRelease.lifecycleId, oldestEligibleRoot);
assert.equal(liveWorkerAfterLeaseExpiry.slotReleased, false);
assert.equal(changedHead.reviewEvidenceValid, false);
assert.equal(sixthSyntheticProgressingStage.allowed, true);
```

- [ ] Run `node --test scripts/tests/factory-lifecycle-engine.test.cjs`; retain RED.
- [ ] Persist selection/grant before dispatch and completion before continuation. Remove the fixed `1..5` control loop in v3; each child executes one stage and records a continuation intent. Queued/held/awaiting-deployment are separate from active processing. Preserve trusted-origin eligibility and exact evidence requirements. A slot is released only after the worker is terminal and side effects are reconciled.
- [ ] Pass focused/full tests; inspect a fixture timeline for code → review rework → retry without a new root or replenishment. Waiting human deployment must allow the next safe ticket to process while preserving release tracking.
- [ ] Commit `feat(factory): continue tickets through durable stage grants`. Rollback uses stop and compatible code; it never fabricates terminal worker evidence.

### Task 8: P07 - Implement typed recovery, reset eligibility and side-effect reconciliation

**Depends on:** P03, P04, P06. **Implements:** F03, F05, F12, F13.

**Create:** `scripts/factory/lifecycle-recovery.cjs`, `scripts/tests/factory-lifecycle-recovery.test.cjs`. **Modify:** `scripts/factory/worker.cjs`, `scripts/factory/wake-controller.cjs`, `scripts/factory/diagnostics.cjs`, `scripts/factory/stop.cjs`, `docs/factory/OPERATIONS.md`.

**Interfaces:** `classifyOutcome({provider,execution,usage,stop}):TypedOutcome`; `planRecovery({lifecycle,outcome,checkpoint,now,capacityReceipt}):RecoveryDecision`; `reconcileEffect({intent,observed}):EffectDecision`; `progressFingerprint({phase,head,criteria,evidence,errorCode}):string`.

- [ ] Add `quota_wait_uses_trusted_reset`, `unknown_reset_does_not_guess_or_probe`, `owner_resume_keeps_same_balance`, `deterministic_failure_without_progress_holds`, `ambiguous_merge_reads_before_retry`, `owner_stop_prevents_next_stage`:

```javascript
assert.equal(unknownReset.nextEligibleAt, null);
assert.equal(unknownReset.reason, "QUOTA_RESET_UNKNOWN");
assert.equal(speculativeModelProbes, 0);
assert.deepEqual(resumed.approved, original.approved);
assert.equal(repeatedUnchangedFailure.reason, "NO_PROGRESS");
assert.equal(unreconciledEffect.dispatchAgain, false);
```

- [ ] Run `node --test scripts/tests/factory-lifecycle-recovery.test.cjs`; retain RED.
- [ ] Implement the typed outcomes enumerated in the spec; no generic-only public error. Use one retry owner, provider-directed delay or backoff/jitter, and current head/evidence before resuming. Unknown resets wait for a supported authenticated capacity receipt; explicit owner resume is a recorded fallback, not proof of autonomous recovery. Restore P03 checkpoints or replay the last durable stage with remaining resources. Reconcile issue/PR/merge/hook intents before repeating writes. Persistent deterministic failures park, safely release ownership and let unrelated eligible work continue.
- [ ] Pass focused/full tests and measure an actual active-agent stop in the controlled acceptance lane. An incomplete usage receipt holds its allocation. Automatic recovery remains an unpassed activation gate if the installed runtime cannot supply a reliable reset/capacity signal.
- [ ] Commit `feat(factory): recover stages with typed holds and preserved balances`. Rollback is stop/hold; never clear grants to make the queue look healthy.

## Stage 4 — Keep supervision alive

### Task 9: P08 - Verify event pickup, free external timer and missed-tick health

**Depends on:** P01, P06, P07. **Implements:** F01, F02, F14.

**Create:** `scripts/factory/supervision-health.cjs`, `scripts/tests/factory-supervision-health.test.cjs`. **Modify:** `scripts/factory/wake-contract.cjs`, `scripts/factory/wake-controller.cjs`, `scripts/factory/pickup-timer.cjs`, `scripts/factory/trusted-wake.cjs`, `ops/cloudflare-pickup/worker.mjs`, `ops/cloudflare-pickup/wrangler.toml`, `.github/workflows/factory-automatic.yml`, `docs/factory/CLOUDFLARE-PICKUP.md`.

**Interfaces:** `recordSelection({source,window,decision,observedAt}):HealthReceipt`; `supervisionHealth({receipts,now,cadenceMs}):{status,missingWindows}`. Retain the existing ten-minute cadence and shared window; two missed expected windows mark degraded. These are operational timing choices, not work/attempt quotas.

- [ ] Add `event_and_timer_share_one_window`, `lost_event_is_recovered_by_timer`, `two_missed_windows_are_degraded`, `forged_or_old_timer_is_rejected`, `free_timer_quota_exhaustion_does_not_upgrade`:

```javascript
assert.equal(admissionsForOneWindow, 1);
assert.equal(lostEventThenTimer.selectedRoot, queuedRoot);
assert.equal(healthAfterTwoMissingWindows.status, "degraded");
assert.equal(forgedTimer.ok, false);
assert.equal(paidFallbackDispatches, 0);
```

- [ ] Run `node --test scripts/tests/factory-supervision-health.test.cjs`; retain RED.
- [ ] Preserve source authentication and replay checks, record every completed selection/hold/idle outcome, and deduplicate maintenance signals. Verify/install only the existing Workers Free timer after account controls pass. It dispatches trusted queue checks, never chooses tickets. Native schedules remain fallback; report delays and simultaneous service outages honestly.
- [ ] Pass tests and record one event pickup, one native schedule, one real timer receipt and one simulated lost event while the PC is off. Missing installation proof means this stage is incomplete; a cron line alone is insufficient.
- [ ] Commit `feat(factory): observe free pickup redundancy and supervision health`. An exhausted timer remains held; no paid upgrade or hidden local-PC dependency.

## Stage 5 — Make every lane consistent

### Task 10: P09 - Repair weekly planning and stage continuation

**Depends on:** P03, P04, P06, P07. **Implements:** F03, F04, F07, F09.

**Create:** `scripts/tests/factory-feature-lifecycle.test.cjs`. **Modify:** `scripts/factory/feature-planner.cjs`, `scripts/factory/feature-run.cjs`, `scripts/factory/feature-meter.cjs`, `scripts/factory/feature-turn.cjs`, `scripts/factory/feature-publication.cjs`, `scripts/factory/feature-trigger.cjs`; existing feature planner/meter/publication tests; `docs/factory/WEEKLY-FEATURES.md` and `.github/workflows/factory-features.yml`.

**Interfaces:** planner consumes `runIncludedStage`; weekly source is `plan:<Bucharest-Monday>`. `continueWeeklyPlan({rootId,resources,week,registry,evidence}):Decision` is added to `scripts/factory/feature-run.cjs`; publication returns existing/new issue intents without duplicate side effects. Separate accepted feature implementation scopes draw their approved root allocations as specified at admission.

- [ ] Add `valid_two_turn_plan_is_not_rejected_by_business_cap`, `failed_output_can_continue_same_week_with_balance`, `empty_plan_has_explicit_reason`, `legacy_unknown_usage_does_not_receive_fresh_envelope`, `duplicate_completion_publishes_once`, `major_stage_requires_prior_approved_live_proof`:

```javascript
assert.equal(validTwoTurnWithinResources.status, "validated");
assert.equal(retry.rootId, firstAttempt.rootId);
assert.equal(unreconciledNovemberPlan.reason, "USAGE_UNAVAILABLE");
assert.equal(publishedParentsForSamePlan, 1);
assert.equal(stageTwoWithoutStageOneLiveProof.ok, false);
```

- [ ] Run `node --test scripts/tests/factory-feature-lifecycle.test.cjs scripts/tests/factory-feature-planner.test.cjs scripts/tests/factory-feature-meter.test.cjs scripts/tests/factory-feature-publication.test.cjs`; retain RED.
- [ ] Remove hardcoded one-turn rejection as a business quota and route planning through P03/P04. Preserve schema validation, source evidence, product ceilings of one major/five minor/up to five major stages, issue publication intents and trusted stage receipts. Treat failed/empty/waiting/completed distinctly. Import trusted November usage and unknown allocations; reconcile or keep held. An explicit bounded resource authorization, if needed, is appended to the historical root and never inferred from a count-only grant. Do not rerun an old week as the current week's new plan.
- [ ] Pass focused/full tests and one included-only structured-output capability case. Demonstrate a resource-preserving same-week continuation and a valid explicit empty result; proposals are allowed outcomes, not guaranteed useful features each week.
- [ ] Commit `fix(factory): recover weekly plans within lifecycle resources`. Restore old mode only before cutover; never delete the failed weekly reservation to enable another attempt.

### Task 11: P10 - Bring dependency and discovery lanes under the same policy

**Depends on:** P04, P06, P07, P09. **Implements:** F03, F04, F08, F09.

**Create:** `scripts/tests/factory-lane-parity.test.cjs`. **Modify:** `scripts/factory/dependencies.cjs`, `scripts/factory/dependency-policy.cjs`, `scripts/factory/discovery-policy.cjs`, `scripts/factory/discovery-run.cjs`, `scripts/factory/discovery-worker.cjs`, `scripts/factory/discovery-finding-run.cjs`, `scripts/factory/functional-discovery.cjs`, `scripts/factory/discovery-intake.cjs`, `scripts/factory/app-checks-budget.cjs`, `scripts/factory/policy.cjs`, `scripts/factory/ticket-ai-budget.cjs`; `.github/workflows/factory-dependencies.yml`, `.github/workflows/factory-discovery.yml`, `.github/workflows/factory-discovery-intake.yml`, `.github/workflows/factory-functional-discovery.yml`; `docs/factory/RESOURCE-POLICY.md`.

**Interfaces:** each selector returns a genuine deterministic `sourceKey`, calls `resolveRoot` and `reserveStage`, and emits the same `TypedOutcome`/`UsageReceipt`. Dependency finding identity stays advisory/package/fix bound; discovery identity stays tested SHA/charter/cadence bound. Remediation child issues cannot mint another repair allowance.

- [ ] Add `all_model_entrypoints_require_cost_and_resource_grant`, `daily_sweep_count_does_not_gate_resources`, `closed_alert_does_not_prove_fix`, `repeat_finding_links_existing_root`, `untrusted_finding_cannot_enter_ready`:

```javascript
assert.equal(unmeteredModelEntryPoints.length, 0);
assert.equal(withinResourcesAfterFormerCount.allowed, true);
assert.equal(closedAlertWithoutFixEvidence.ready, false);
assert.equal(repeatFinding.rootId, originalFinding.rootId);
assert.equal(forgedFinding.ready, false);
```

- [ ] Run `node --test scripts/tests/factory-lane-parity.test.cjs`; retain RED, plus the relevant existing dependency/discovery policy suites.
- [ ] Replace count admission in every lane; retain advisory validation, version compatibility, source identities, synthetic/disposable isolation, replay and held-fix evidence. Keep parser/receipt size bounds and crash timeouts. Inventory all references to legacy variable names and literal loop/session gates with `rg`; classify each as removed business quota, old-mode compatibility or retained technical/product bound in the resource policy document.
- [ ] Pass focused/full tests and a no-network parity matrix for app repair, weekly planning, feature stage, dependency repair, functional/AI discovery, production monitor repair and control-only supervision. No lane may bypass USD 0 or spend another lane's envelope.
- [ ] Commit `refactor(factory): unify lifecycle resources across work lanes`. This stage is mandatory before deleting legacy variable support at P17.

## Stage 6 — Report and detect app bugs

### Task 12: P11 - Add owner reporting and sanitized first-party observations

**Depends on:** P01, P02. **Implements:** F08, F14.

**Create:** `src/components/ReportProblem.tsx`, `src/utils/factoryObservations.ts`, `src/components/FactoryErrorBoundary.tsx`, `backend/factory-observations.ts`, `backend/factory-observation-routes.ts`; `src/components/__tests__/ReportProblem.test.tsx`, `scripts/tests/factory-observation-store.integration.cjs`, `cypress/tests/ui/factory-report.spec.ts`. **Modify:** `package.json` (`test:production`), `src/containers/PrivateRoutesContainer.tsx`, `src/components/MainLayout.tsx`, `src/components/NavDrawer.tsx`, `src/containers/App.tsx`, `backend/app.ts`, `backend/main.ts` for idempotent observation-table initialization with the existing pool. Keep `backend/postgres-state.ts` unchanged. Wrap authenticated content in the new boundary; global observation listeners are registered/removed by the authenticated layout. Workboard navigation is added later in P13.

**Interfaces:** `buildReportIssueURL({symptom,steps,expected,routeKey,release}):string`; `recordObservation({category,routeKey,release,observedAt}):Promise<void>`; `readObservationPage({cursor}):Promise<{items,nextCursor}>`. Create a separate PostgreSQL aggregate/outbox table through an idempotent reviewed startup migration; do not append observations to the serialized `rwa_state` row. Server stamps release and accepts only fixed route/category vocabularies and bounded fields.

- [ ] Add `report_prefills_but_does_not_authorize`, `observer_strips_private_fields`, `duplicate_sightings_aggregate`, `transaction_failure_does_not_break_user_request`, `collector_is_read_only_and_secret_scoped`:

```javascript
assert.equal(new URL(reportURL).origin, "https://github.com");
assert.equal(browserContainsGitHubToken, false);
assert.equal(storedObservation.requestBody, undefined);
assert.equal(storedObservation.session, undefined);
assert.equal(twoIdenticalSightings.distinctGroups, 1);
assert.equal(unauthorizedCollectorResponse.status, 401);
```

- [ ] Run `yarn test:unit:ci src/components/__tests__/ReportProblem.test.tsx` and `yarn build:production` followed by `node --test --test-concurrency=1 scripts/tests/factory-observation-store.integration.cjs`; retain RED. The store test imports `dist/server/backend/factory-observations.js`, matching the existing PostgreSQL test pattern, and requires a disposable `_test` database. Add this separate integration filename to the `test:production` script in `package.json`; it is deliberately outside the `factory-*.test.cjs` unit glob. Run the Cypress spec against the disposable local app to capture missing UI behavior.
- [ ] Add the authenticated Report a problem form, fixed GitHub repository URL and explicit submit-on-GitHub flow; app identity never authorizes factory admission. Show existing ready/queued issue links. Capture only render/unhandled/server-error categories without payloads or arbitrary instructions. Apply origin checks, byte bounds, fixed categorical aggregation and abuse controls as technical protections. Add a server-only read collector secret on trusted main, never PR/model jobs or the browser. Read has no acknowledgement mutation; cursor is monotonic and replayable. Separate the collector and observation routes from serialized business-state middleware. Telemetry failures cannot fail the original transaction. Bound aggregate storage to a verified free-database allocation; display capture overflow/retention gaps instead of claiming every fault was retained.
- [ ] Pass app validation, disposable PostgreSQL tests, report Cypress spec and production-browser checks. Seed synthetic secrets/payment/session strings and prove none persist or leave the browser. Disable observation capture independently if it affects app reliability.
- [ ] Commit `feat(app): report problems and collect bounded fault observations`. Database rollback disables writes/collector; it does not drop the table or production data automatically.

### Task 13: P12 - Turn observations into verified queued findings

**Depends on:** P06, P07, P10, P11. **Implements:** F02, F08, F09.

**Create:** `scripts/factory/observation-intake.cjs`, `.github/workflows/factory-observation-intake.yml`, `scripts/tests/factory-observation-intake.test.cjs`. **Modify:** `scripts/factory/functional-discovery.cjs`, `scripts/factory/functional-discovery-contract.cjs`, `scripts/factory/discovery-intake.cjs`, `scripts/factory/discovery-oracles.cjs`; `docs/factory/PRODUCTION-MONITORING.md`.

**Interfaces:** `collectObservations({cursor,client,store}):CollectionResult`; `matchObservation({observation,oracleRegistry}):{oracleId:string|null,reason}`; `verifyObservation({observation,oracleId,testedHead}):VerifiedFinding`; `publishVerifiedObservation({finding,root}):PublicationReceipt`. The collector uses fixed configured server origin and read-only secret; model content cannot select a URL.

- [ ] Add `cursor_advances_only_after_durable_save`, `replayed_page_is_idempotent`, `unmapped_hint_never_invokes_model`, `fixed_oracle_reproduces_on_current_main`, `busy_slot_keeps_ready_finding_queued`, `same_bug_links_existing_issue`:

```javascript
assert.equal(cursorAfterFailedPersistence, originalCursor);
assert.equal(uniqueFindingsAfterReplay, 1);
assert.equal(unmappedHint.status, "awaiting_reproduction");
assert.equal(modelCallsFromUnmappedHint, 0);
assert.equal(unverifiedHint.factoryReady, false);
assert.equal(busyVerifiedFinding.processingStarted, false);
```

- [ ] Run `node --test scripts/tests/factory-observation-intake.test.cjs`; retain RED.
- [ ] Persist the bounded page before cursor advance, verify fixed current-main disposable oracles independently and use existing trusted-origin publication. Only verified supported faults become ready. Unreproduced hints remain visible with the missing oracle/reproduction reason; the manual owner contract can supply missing business context. Add current application journeys for acceptance/decline balances and other explicitly specified behaviors; telemetry alone cannot detect silent wrong balances. Revalidate #333 and link its root if equivalent rather than creating a duplicate.
- [ ] Pass focused/full tests and one busy-to-queued-to-next trace. Prove a malicious browser message cannot choose a command, issue author, ready label, URL, prompt or paid path. Demonstrate an unmapped fault stays visible without claiming automatic repair coverage.
- [ ] Commit `feat(factory): verify app observations before queued repair`. Rollback pauses the collector and retains its cursor/evidence; no lost page or automatic duplicate intake.

## Stage 7 — Explain what is happening

### Task 14: P13 - Publish a sanitized status snapshot and app workboard

**Depends on:** P06, P07, P08, P09, P12. **Implements:** F14.

**Create:** `scripts/factory/status-contract.cjs`, `scripts/factory/status-snapshot.cjs`, `src/components/FactoryWorkboard.tsx`, `src/components/__tests__/FactoryWorkboard.test.tsx`, `scripts/tests/factory-status-snapshot.test.cjs`. **Modify:** `src/components/MainLayout.tsx`, `src/components/NavDrawer.tsx`, `src/containers/PrivateRoutesContainer.tsx`, `.github/workflows/factory-automatic.yml`, `docs/factory/OPERATIONS.md`.

**Interfaces:** `buildStatusSnapshot({ledger,features,monitor,health,observedAt}):PublicStatus`; `validatePublicStatus(value):PublicStatus`. `PublicStatus` includes schema, observedAt, supervisor health, active stage, queue order/age, resource approved/consumed/reserved by field, explicit hold reason, provider scope/reset or unknown, weekly outcome, deployment candidate/approval/live release and verified/unknown cost-control status. Publish at fixed `factory/activity/status.json`; browser reads a cached fixed-origin response without credentials.

- [ ] Add `unknown_reset_is_shown_as_unknown`, `awaiting_deploy_is_not_active_worker`, `stale_snapshot_is_visible`, `public_snapshot_uses_allowlist`, `out_of_order_snapshot_does_not_overwrite_newer`:

```javascript
assert.equal(publicStatus.provider.nextEligibleAt, null);
assert.equal(publicStatus.processing.lifecycleId, activeRoot);
assert.equal(publicStatus.awaitingDeployment.includes(mergedRoot), true);
assert.equal(renderedOldSnapshot.showsStale, true);
assert.equal(publicSnapshotContainsPrivateFields, false);
```

- [ ] Run `node --test scripts/tests/factory-status-snapshot.test.cjs` and `yarn test:unit:ci src/components/__tests__/FactoryWorkboard.test.tsx`; retain RED.
- [ ] Generate snapshots from allowlisted trusted fields after durable transitions, guarded against out-of-order writes. Explain idle, queued, resources exhausted, provider exhausted, no-progress, evidence stale, awaiting reproduction and awaiting named approval. Show exact units and no invented Pro percentage. Link existing issues and approved candidate evidence. Cache the fixed public snapshot; app rendering never blocks on GitHub availability.
- [ ] Pass controller/app tests, types/lint and production-browser checks, including snapshot offline/stale fixtures. Confirm no token, hook, private setting evidence, raw error or transcript appears in network payloads.
- [ ] Commit `feat(app): show factory queue resources and explicit holds`. Rollback hides the view, not its audit evidence or queue.

## Stage 8 — Complete releases and incidents

### Task 15: P14 - Reconcile deployments, release coverage and incident retirement

**Depends on:** P05, P06, P07, P10, P13. **Implements:** F03, F10, F11, F12.

**Create:** `scripts/factory/release-coverage.cjs`, `scripts/factory/deploy-reconcile.cjs`, `scripts/tests/factory-release-coverage.test.cjs`, `scripts/tests/factory-deploy-reconcile.test.cjs`. **Modify:** `.github/workflows/factory-deploy.yml`, `scripts/factory/ticket-closure.cjs`, `scripts/factory/monitor-state.cjs`, `scripts/factory/feature-priority.cjs`; existing ticket closure tests; deployment/monitoring docs.

**Interfaces:** `buildReleaseCoverage({candidate,roots,ancestry,witnesses}):CoverageManifest`; `reconcileDeploy({candidate,currentMain,runs,hookIntents,live}):DeployDecision`; `completeCoveredRoots({manifest,approval,liveProof}):CompletionReceipts`; `retireIncident({incident,observations,repairProof}):IncidentDecision`. Shared jobs debit `release:<candidateSHA>` once; tickets retain references and cannot reuse it to refill code/review.

- [ ] Add `old_waiting_candidate_is_terminal_before_resume`, `approval_cancellation_race_cannot_deploy_stale_head`, `unknown_hook_result_is_reconciled`, `release_b_covers_a_only_with_behavioral_witness`, `reverted_repair_stays_open`, `shared_jobs_settle_once`, `healthy_observation_is_not_shipped_fix`:

```javascript
assert.equal(staleApprovedCandidate.hookInvocations, 0);
assert.equal(unknownHookDecision.retryHook, false);
assert.equal(revertedAInB.completedRoots.includes(rootA), false);
assert.equal(validBCompletesA.completionCountForRootA, 1);
assert.equal(sharedDeployReceiptsChargedToReleaseB, 1);
assert.equal(healthyWithoutPatch.status, "observed-recovered");
```

- [ ] Run `node --test scripts/tests/factory-release-coverage.test.cjs scripts/tests/factory-deploy-reconcile.test.cjs scripts/tests/factory-ticket-closure.test.cjs`; retain RED.
- [ ] Persist candidate coverage before approval, including each criteria hash, reviewed merge and named passing witness on that candidate. Recheck exact current main/CI immediately before hook. Supersede only proven unstarted candidates and require terminal evidence; reconcile all existing hook intents. A superseding release can complete multiple tickets only with ancestry plus passing non-skipped behavioral proof and exact approved live SHA. Separate observed recovery from shipped completion, retain failed grants, and rearm monitoring using the existing required trusted observations rather than an arbitrary one-green sample.
- [ ] Pass focused/full tests and isolated deployment decision fixtures. At controlled rollout, observe one real named approval and exact live release; do not approve or invoke production automatically. Verify waiting deployment does not occupy the repair worker and stale candidate cleanup cannot cancel an already-started ambiguous effect.
- [ ] Commit `feat(factory): reconcile releases with exact coverage and incident proof`. Rollback stops deployment writes; it never bypasses the human environment gate or assumes a cancelled hook did nothing.

## Stage 9 — Retain history within free storage

### Task 16: P15 - Archive terminal history without losing deduplication or consumption

**Depends on:** P02, P04, P14. **Implements:** F06, F12.

**Create:** `scripts/factory/lifecycle-archive.cjs`, `scripts/tests/factory-lifecycle-archive.test.cjs`. **Modify:** `scripts/factory/github.cjs`, `scripts/factory/metadata-store.cjs`, `scripts/factory/wake-store.cjs`, `scripts/factory/wake-contract.cjs`, `scripts/factory/lifecycle-store.cjs`, retention settings in affected workflows; `docs/factory/OPERATIONS.md`.

**Interfaces:** `planArchive({root,records,byteLimits}):ArchivePlan`; `commitArchive({expectedRef,plan}):ArchiveReceipt`; `loadProof({reference}):VerifiedProof`. Honor existing service/parser byte ceilings; compact before the root's existing warning boundary, not by deleting arbitrary oldest unresolved records.

- [ ] Add `archive_preserves_all_hash_references`, `old_source_tombstone_blocks_readmission`, `unsettled_grant_never_archives_as_terminal`, `expired_artifact_has_durable_essential_proof`, `archive_and_new_grant_cas_safely`:

```javascript
assert.equal(hash(loadedArchive), archiveReference.digest);
assert.equal(replayedArchivedSource.canAdmitNewAllowance, false);
assert.equal(unsettledGrantInTerminalArchive, false);
assert.deepEqual(consumptionAfterArchive, consumptionBeforeArchive);
assert.equal(lostParentTreeFiles.length, 0);
```

- [ ] Run `node --test scripts/tests/factory-lifecycle-archive.test.cjs`; retain RED.
- [ ] Write content-addressed sanitized archives and root tombstones atomically, keep unresolved/live intents indexed, and verify references before compaction. Archive essential regression/review/merge/deploy proof before short-lived artifacts expire. Set retention within verified included storage; retain the smallest sufficient sanitized proof, never raw model conversations. Root capacity exhaustion is a typed maintenance hold, not permission to discard history.
- [ ] Pass tests and a large synthetic history rehearsal near each existing byte boundary; reload old proofs and reject old-source re-admission after multiple rotations.
- [ ] Commit `feat(factory): archive lifecycle evidence with durable deduplication`. Rollback pauses compaction; never rewrites old totals or removes tombstones.

## Stage 10 — Prove the complete system

### Task 17: P16 - Run the end-to-end fault and control matrix

**Depends on:** P08–P15. **Implements:** F01–F15.

**Create:** `scripts/factory/acceptance-matrix.cjs`, `scripts/tests/factory-lifecycle-e2e.test.cjs`, `docs/factory/ACCEPTANCE-LIFECYCLE-V3.md`. **Modify:** `scripts/factory/drill-sandbox.cjs` and `scripts/tests/factory-drill-sandbox.test.cjs` only where needed to inject fixture outcomes, without weakening its isolation.

**Interfaces:** `runAcceptanceMatrix({adapters,scenarios,clock}):MatrixReport`. `MatrixReport` includes input identity, expected/actual transitions, resource before/after, side-effect identities, pass/fail and sanitized evidence refs. Fixture adapters never call paid services or production writes.

- [ ] Add end-to-end assertions for every row below. First retain RED for any missing transition; use injected quota/error events rather than deliberately burning Pro usage. The matrix report must satisfy these named fixture assertions:

```javascript
assert.equal(report.failedCriticalScenarios.length, 0);
assert.equal(report.paidServiceCalls, 0);
assert.equal(report.duplicateExternalEffects, 0);
assert.equal(report.balanceReplenishmentsFromRetries, 0);
assert.equal(report.unverifiedTicketClosures, 0);
```

- [ ] Run `node --test scripts/tests/factory-lifecycle-e2e.test.cjs`; require all fixture rows PASS. Run the repository's complete required CI once after the final combined changes, including existing source-scanner, action-boundary, credential-free Docker/drill and browser suites.
- [ ] Execute the controlled included-only live cases after all relevant account gates pass: one native PR lifecycle, event/timer pickup, actual stop, weekly structured output, one owner-approved deployment and exact release verification. Reuse existing valid course evidence where applicable; do not manufacture a provider exhaustion event or a production incident for a screenshot.
- [ ] Publish the measured capability/profile and acceptance report. Classify unsupported reset metering, unknown account hard stops, stale live proof or failed kill latency as an unmet gate, never a footnote under “complete.”
- [ ] Commit `test(factory): prove lifecycle quota recovery and delivery controls`. Fresh whole-branch review checks the new trust boundaries and all retained protections before any cutover.

| Scenario                             | Required evidence                                                                                  |
| ------------------------------------ | -------------------------------------------------------------------------------------------------- |
| Bug appears during active repair     | Durable finding/owner issue waits; same slot starts it after verified release                      |
| Duplicate events and lost event      | One root/grant; free fallback eventually selects it                                                |
| Local resource exhaustion            | Root parks with unchanged approved/consumed values; unrelated eligible work can proceed            |
| Provider quota/reset                 | Affected work waits; supported signal resumes the same balance; unknown signal stays held          |
| Coder stops mid-patch                | Scanned exact-base checkpoint restores or last stage replays; usage is not reset                   |
| Missing/duplicate/auxiliary usage    | No undercount, no double count; unknown reservation stays held                                     |
| Native CI races/cancellation         | Heavy jobs admitted; every attempt/job charged once; no duplicate explicit run                     |
| No progress or changed main          | Deterministic loop holds; changed evidence invalidates review/CI appropriately                     |
| Weekly two-turn output/failure/empty | Valid output accepted within resources; continuation same root; empty explicitly explained         |
| Malicious browser or issue input     | No trusted ready status, command, URL, secret, model call or billing path from a hint              |
| Old/new deployment and revert        | Stale hooks refused; approved exact release closes only behaviorally covered roots                 |
| Observed monitor recovery            | Distinct from shipped repair; incident rearms only with trusted completion evidence                |
| Owner stop                           | No next stage; actual active-agent interruption measured against the one-minute course target      |
| Schema/archive replay                | Files/proofs/totals survive; legacy readers fail closed; no new allowance from old identities      |
| PC off/service failure/free quota    | Supervisor receipts and holds remain observable; no purchase, paid fallback or local-PC dependency |

## Stage 11 — Activate and hand over

### Task 18: P17 - Perform one controlled cutover and demonstrate sustained operation

**Depends on:** P00–P16. **Implements:** F01–F15.

**Modify:** `docs/factory/CUTOVER.md`, `docs/factory/RESOURCE-POLICY.md`, `docs/factory/OPERATIONS.md`, `docs/factory/ACCEPTANCE-LIFECYCLE-V3.md`, current human-action log and course evidence index. Remove old count-variable defaults/examples from live v3 workflow/action configuration after parity proof; retain explicit legacy evidence readers only. No new test is needed for recording observed operator evidence; rerun affected contract tests if configuration changes.

**Interfaces:** consumes signed-off baseline/cost receipts, runtime capability, selected profile digest, migration dry run, acceptance matrix and fresh review; produces a dated activation receipt linking old/new refs, terminated legacy attempts, effective policy and PC-off evidence.

- [ ] Confirm all blocking gates: USD 0 account controls; selected complete profiles; trustworthy metering/in-flight bound; demonstrated quota-resume signal; native CI admission/provenance; all-lane parity; current-main review/CI; archive recovery; named production environment protection. Missing any critical gate means remain stopped/old mode with a specific reason.
- [ ] Use the supported owner stop. Finish or reconcile every active legacy worker and separately every waiting/in-flight legacy deploy/hook. Verify terminal states from the API. Record cancellation results and existing side effects; do not infer safety from new schema incompatibility.
- [ ] Migrate from the pinned expected state ref, verify root/record/receipt hashes and totals, prove old readers reject v3, select the recorded profile digest, and enable one slot. Remove live daily/coding/review/retry/session business gates and the old five-cycle loop together; retain technical watchdogs, independent review, source constraints and product-scope ceilings.
- [ ] Resume and observe **12–24 hours with the PC off**, spanning event pickup, timer checks and next-item handoff. Mark real quota/provider/hosting waits honestly. If a critical fault occurs, durable-stop and forward-fix; do not downgrade ledger state. Do not declare 24-hour availability from a short local demonstration.
- [ ] Assemble the human-readable operations guide: where to report a bug, what `queued`/held states mean, how to inspect balances/reset uncertainty, stop/resume on the same root, approve exact production, inspect the timer, reconcile side effects and recover archives. Record the final evidence and commit `docs(factory): record v3 cutover and unattended acceptance` only after the observations exist.

### Course path and sequencing

The full transformation is not a promise to complete every stage before M1. The supplied M1 document states **1 December 2026, 23:59 campus time**, a narrated video of at most ten minutes and a one-A4-page guide. Confirm the campus timezone from the course rather than substituting the workstation timezone.

For M1, prioritize a real existing ticket-to-production trace with named approval, fresh review, tests and the six required controls; disclose every human action. Use valid existing evidence if it meets the rubric. For M2, add the automatic detect → verified ticket → repair sequence, cost cap, active-agent stop and unattended evidence. Preserve winter operation logs and the January live-fault preparation separately. A plan, fixture run or prototype is never evidence of a shipped production repair.

## 5. Definition of done

The factory reaches the requested state only when all the following are evidenced:

- Owner report and a covered automatic fault become visible, verified queued work and start after the current worker is safely released.
- One immutable root tracks each complete ticket/action, with all own code/review/retry/CI usage settled or explicitly reserved; shared release jobs are charged once to a referenced delivery action.
- The old 20/day, coding/review/retry/session quotas no longer gate v3. Concrete measured resource profiles and review reserves do.
- Provider exhaustion preserves work and balances; a demonstrated trusted signal permits automatic continuation. Unknown resets and exhausted individual roots remain explicit holds.
- Weekly planning reports proposals, an explicit empty result or an actionable hold and recovers without erasing its week's consumption.
- Native CI, fresh review, exact-head merge, named production approval, exact release verification, incident recovery and archive proofs survive the new orchestration.
- Events and the observed free timer supervise the queue with the PC off; health reveals missed checks and free service exhaustion.
- Every external service is verified to stay within included/free use without additional charges; no paid fallback exists. **USD 0 additional cost remains fixed.**

## 6. Sources and execution caveats

Repository anchors, runtime documentation and service policy sources are linked in the [companion specification](../specs/2026-11-29-factory-target-state.md#11-sources-and-baseline-anchors). Additional important primary references:

- [Claude plan support for Agent SDK and headless Claude Code](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan) and [authentication](https://code.claude.com/docs/en/authentication): as checked on 29 November 2026, subscription sign-in remains the included route. Do not switch to linked Console API credits or offer subscription credentials as an end-user AI service.
- [GitHub workflow-run events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run): `requested` is absent on reruns; use authenticated `in_progress`/reconciliation for those attempts and hold heavy jobs until their grant exists.

- [Claude SDK usage accounting](https://code.claude.com/docs/en/agent-sdk/cost-tracking): distinguish cumulative events, caches and auxiliary model usage; estimates are not actual subscription bills.
- [Claude CLI budget behavior](https://code.claude.com/docs/en/cli-reference): a dollar-estimate switch cannot enforce USD 0 incremental subscription charges or substitute for whole-lifecycle accounting.
- [Claude usage credits controls](https://support.claude.com/en/articles/12429409-manage-usage-credits-for-paid-claude-plans): verify included-only account behavior and disabled credits before unattended use.
- [GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions) and [budgets](https://docs.github.com/en/billing/how-tos/set-up-budgets): standard public runners and storage have different rules; alerts are not universal hard stops.
- [Render Free](https://render.com/docs/free), [Neon Free plans](https://neon.com/docs/introduction/plans), [Cloudflare Workers limits](https://developers.cloudflare.com/workers/platform/limits/): verify current plan/overage/suspension behavior; never add a paid tier to keep work running.

There is no universal runner-time allowance per ticket. This plan selects runner-time profiles from measured complete lifecycles and configured job bounds. Runtime/account capability gaps are explicit stage gates. The plan itself makes no claim that any code, account setting or production behavior has already changed.
