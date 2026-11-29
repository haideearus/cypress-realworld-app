# Factory Target State Specification

**Date:** 29 November 2026, Europe/Bucharest.
**Repository:** haideearus/cypress-realworld-app, base `main`.
**Inspected baseline:** `92c77a92785b80e1f0da750496e64df1d3b70f55`. A final read found main at `a53f68c36750e77add579e62426e7bf87d55a4d7` after PR #334; the only intervening changes were `scripts/seedDataUtils.ts` and `src/__tests__/generateSeedData.test.ts`. Rebase and recheck before execution.
**Companion:** [Factory implementation plan](../plans/2026-11-29-factory-implementation-plan.md).
**Status:** Target design for the requested implementation plan. No code, workflow, account control or production setting has been changed by this specification.

## 1 Purpose and success criteria

Build a continuously supervised software factory that detects covered faults, accepts owner reports, queues work, implements and tests fixes, obtains a fresh independent agent review, merges through protected checks, waits for named human production approval, verifies the release and advances the next eligible work item. It runs while the owner's PC is off, within included/free service allowances.

The existing Claude Pro subscription is allowed. **Every additional monetary charge is forbidden: incremental monetary allowance is exactly USD 0.** Resource limits govern fairness and runaway work inside included capacity; they never authorize buying capacity.

| ID  | Target requirement                                                                                                                    | Completion evidence                                                                                 |
| --- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| F01 | Events and an independently observed free timer keep queue supervision alive.                                                         | Recorded event, timer, missed-tick alarm and fallback receipts while the PC is off.                 |
| F02 | One processing slot; work submitted while busy waits durably and starts after verified slot release.                                  | A busy-to-next-ticket trace, including a lost-event case.                                           |
| F03 | One run means the complete accepted lifecycle of a ticket or action.                                                                  | Code, review, CI, retries and recovery debit the same immutable lifecycle ID.                       |
| F04 | Daily ticket, code/review/retry/session count caps cease to be admission quotas.                                                      | A fixture exceeds former counts but remains within its approved resource envelope.                  |
| F05 | Provider quota exhaustion checkpoints work and resumes the same balance after eligibility returns.                                    | Sanitized rejection/reset fixture and an included-usage live observation when available.            |
| F06 | No metered AI API, credit purchase, extra usage, recharge, paid fallback, paid runner or upgrade.                                     | Source guards, negative fixtures and dated owner account-control evidence.                          |
| F07 | Weekly feature planning produces validated proposals or a specific empty/held result and can recover within its weekly action budget. | Compatible structured-output execution, registry publication and stage progression.                 |
| F08 | An owner can report a bug from the app; covered runtime faults enter verified discovery without manual repair dispatch.               | Manual report and automatic observation-to-reproduction traces.                                     |
| F09 | Failing-before/passing-after evidence, exact-head CI and fresh-context independent review remain mandatory.                           | Rejected missing/stale/placeholder evidence and one valid complete repair.                          |
| F10 | Production requires named human approval for the exact candidate; stale undeployed candidates do not obstruct newer eligible ones.    | Supersession race tests, approval record and exact live release.                                    |
| F11 | Monitoring distinguishes observed recovery from a shipped fix and rearms only with trusted evidence.                                  | Recovered-without-patch and approved-deployed-patch receipts.                                       |
| F12 | Audit, grants and historical consumption survive retries, migration and archive rotation.                                             | Hash-verified history and replay/refusal tests.                                                     |
| F13 | The owner stop remains effective across all new agents and schema versions.                                                           | A measured active-agent stop within the course's one-minute target; failures are reported honestly. |
| F14 | Status explains active work, waiting work, resource balance, quota scope/reset, blocked reason and deployment state.                  | Public-snapshot schema and UI tests; no credential or private payload exposure.                     |
| F15 | M1/M2 demonstrations and the human log can be assembled from real evidence.                                                           | One traceable course evidence index with explicit remaining gaps.                                   |

Always working means the supervisor remains available and preserves work. Empty queues are idle. Busy slots serialize work. External quota, outages, owner stop, unresolved side effects and mandatory human decisions are explicit states; none may be mislabeled success. No provider can guarantee uninterrupted free hosting or immediate scheduler delivery.

## 2 Architecture decisions

Extend the existing CommonJS controllers and GitHub Actions workflows; retain React/TypeScript, Express, PostgreSQL and Yarn. Do not introduce Temporal, LangChain, a paid gateway, a new cloud database or another AI provider. Those systems supplied research patterns, not execution dependencies.

Keep a single processing slot. A lifecycle can remain open awaiting deployment while holding no worker. All model roles use the included Claude Code subscription route and the existing restrictions on tools, hooks, MCP, candidate edits and credentials. Separate trusted controllers perform publishing and merging.

Introduce ledger schema 3 on `factory/state`. Keep `activeTickets` with capacity one, immutable references to legacy evidence, lifecycle indices and current receipts. Write lifecycle records and the root index in the **same Git commit**, retaining the parent tree, then advance the ref with the existing non-force compare-and-swap discipline. Old v1/v2 code must reject schema 3. Do not depend on it preserving new files or interpreting new grants.

Deploy dual-reader code before migration. Finish or safely settle active legacy parents, use the supported stop, migrate from a pinned expected commit, verify old readers fail closed, then resume the exact authorized profile. Schema rollback means supported new code reading preserved evidence; never rewrite the ledger to an older schema or delete usage.

Run new model stages through a trusted local supervisor around the official Claude Code subscription runtime. Begin with the action's inspected SDK `0.3.322`, integrity-pinned in a separate trusted tools lockfile. Never instantiate the general Messages API client or accept an API key. Retain the current action until the replacement has equivalent auth, tools, scan and output protections. A capability gate must prove stream metering, interruption and quota-signal behavior before resource enforcement becomes authoritative.

## 3 Shared contracts

All interfaces below are new proposed contracts. They are not claims about exports already present in the repository. CommonJS implementations use JSDoc types and Node built-ins; no new application framework is required.

```typescript
type Resources = {
  inputTokens: number; // fresh input; cache tokens excluded
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  runnerMs: number;
};
type Phase =
  | "triage"
  | "code"
  | "ci"
  | "review"
  | "merge"
  | "deployment"
  | "verify-live"
  | "plan"
  | "discover";
type Status =
  | "queued"
  | "running"
  | "waiting-provider"
  | "waiting-ci"
  | "awaiting-production-approval"
  | "held-resources"
  | "held-evidence"
  | "held-side-effect"
  | "stopped"
  | "completed"
  | "observed-recovered"
  | "failed";
type Identity = {
  workflowPath: string;
  workflowSha: string;
  runId: string;
  runAttempt: number;
  jobId: string;
  head: string;
};
type Lifecycle = {
  id: string;
  kind: string;
  sourceKey: string;
  issue: number | null;
  criteriaHash: string;
  phase: Phase;
  status: Status;
  head: string;
  policyId: string;
  approved: Resources;
  consumed: Resources;
  reserved: Resources;
  reviewReserve: Resources;
  nextEligibleAt: string | null;
  reason: string | null;
};
type UsageReceipt = {
  eventId: string;
  lifecycleId: string;
  grantId: string;
  identity: Identity;
  sessionId: string;
  model: string;
  kind: "snapshot" | "final" | "interrupted";
  complete: boolean;
  values: Partial<Resources>;
  sourceDigest: string;
  observedAt: string;
};
```

Resource fields are nonnegative safe integers in their stated units. Missing receipt fields are unknown, not zero. A receipt's event identity and scope determine whether it is a delta or a cumulative snapshot; ingestion converts to one canonical delta without summing cumulative totals twice. Unknown interruption usage retains its allocation until reconciliation. Auxiliary model work belongs to the same run. Any model whose usage cannot be attributed makes settlement incomplete.

Source keys are deterministic: ordinary issue `issue:<number>` with an immutable admission criteria hash; weekly planner `plan:<Bucharest-Monday>`; discovery action `discover:<testedSHA>:<charter>:<cadence-slot>`. Bind the first accepted source to a root identity before execution. Later title/body edits append an amendment; they never change the root or refill its budget. Reopened/recreated issues and recategorized sightings are compared against the accepted contract and linked when they concern the same scope. Genuinely new owner-approved scope needs a separate admission receipt stating the difference. Approved child work allocates from the root envelope.

Shared main CI/deployment work belongs to the legitimate action `release:<candidateSHA>`, once, with its own selected resource envelope; tickets reference that action rather than charging the same jobs repeatedly. PR CI belongs to its ticket. Controller-only supervision uses `supervision:<Bucharest-Monday>` and cannot fund model work. Creating another workflow attempt never creates another action. Release attempts on the same candidate retain the same action and balance; a new accepted main commit may create a new release action, not another allowance for the old ticket's failed code/review.

## 4 Resource policy and zero additional charges

Each accepted ticket or action gets one hard allowance for the sum of runner
milliseconds across all jobs. Before dispatch, reserve each job's configured
platform timeout and its cleanup allowance. Include parallel jobs, retries and
reruns. Keep enough time for independent review. Settle against matched terminal
jobs and retain allocations with unknown time. The worker leaves cleanup headroom
inside its reserved stage. An overrun holds the lifecycle and preserves the observed
duration for reconciliation.

Task P04 reports elapsed runner time from complete lifecycles with separate
coverage for failures and missing observations. Activation needs an evidence-bound
profile with a concrete runner-time allowance. A missing profile produces
`HOLD_POLICY_NOT_SELECTED`.

Track reported input, output, cache reads and cache writes on the same root.
Unknown helper coverage, missing receipts and interruption remain explicit.
Reported token counts and API-equivalent costs do not establish a strict
remaining token balance or permission to incur charges. Provider quota exhaustion
parks the affected stage. Resume uses a trusted provider reset or capacity signal
and preserves the lifecycle allowance and prior usage.

Zero-charge controls cover more than model credentials: usage credits off; no purchased-credit or auto-reload path; only verified included models/features; standard public GitHub runners; free hosting/database/storage/timer plans; applicable billing hard stops; storage retention; no paid telemetry. The owner records dated account evidence where repository tools cannot inspect it. Do not publish raw billing data or credentials. A missing required control produces `HOLD_COST_CONFIGURATION` before unattended activation.

## 5 Execution and recovery

One stage executes per durable grant. The controller persists selection before dispatch, observes the exact attempt, settles evidence and schedules continuation. GitHub workflow IDs are children of the lifecycle. Model processes hold no Git write token, App private key or deploy hook. Candidate code never supplies the trusted runner, policy or collector.

The state transition and receipt are durable before the next stage is eligible. Reconcile uncertain writes by reading the actual issue/branch/PR/merge/deployment effect and matching identity. An elapsed lease is not proof that its worker is terminal. A live worker retains ownership. Cancellation or lost responses retain unresolved allocations until trusted evidence permits release.

A portable checkpoint contains the trusted controller version, exact base/head, stage/grant IDs, acceptance and tool-policy digests, sanitized structured results, and a locally validated/scanned patch plus regression test where a patch exists. Store it in a digest-verified artifact before expiry, with a durable metadata pointer. On a fresh runner, verify all identities and scans before restoring into a clean checkout. If no valid patch was saved, replay from the last durable stage using the same remaining balance. Never restore the coder's conversation into independent review. Record incomplete usage separately from patch recoverability.

Keep native PR/push CI provenance and required checks. Add a trusted `workflow_run` (`requested`, `in_progress`, `completed`) CI admission controller and a native read-only admission job before expensive parallel jobs. For factory writes, reserve expected CI resources before publication/merge; bind the resulting native run/attempt rather than also dispatching duplicate CI. Human pushes/PRs receive a separate admitted check action, or hold before heavy jobs if no allocation exists. Bootstrap job time is covered by the supervision envelope. Sum each parallel job's actual runner milliseconds, including failed/cancelled attempts; unknown cancelled durations retain their reservation. Explicit repair CI can replace a missing native run only through the same expected identity contract; it cannot masquerade as native PR evidence. The existing merge gate must continue to require genuine native checks on the exact PR head.

Use typed outcomes: `PROVIDER_QUOTA_EXHAUSTED`, `RATE_LIMIT_WAIT`, `RUN_RESOURCES_EXHAUSTED`, `USAGE_UNAVAILABLE`, `NO_PROGRESS`, `PAID_PATH_FORBIDDEN`, `AUTH_REQUIRED`, `CURRENT_MAIN_CI_REQUIRED`, `EVIDENCE_STALE`, `SIDE_EFFECT_UNCERTAIN`, `OWNER_STOP`, `IDLE`, `COMPLETED`. Add safe bounded diagnostics, not transcripts, raw responses or generic-only failure messages.

Retries target the failed stage, use remaining lifecycle resources and one responsible retry layer, and apply provider-directed delay or backoff with jitter. The fingerprint of an unchanged deterministic failure prevents repeatedly buying the same assessment or CI. Transient infrastructure waits and genuinely changed evidence have different fingerprints. Technical byte bounds, service throttling, crash watchdogs and source checks remain; they are not replacements for the removed business quotas.

Priority is explicit: reconcile uncertain global merge/deploy effects; finish eligible admitted work; verified active production incidents; ready weekly turn; owner-priority app issues; other app issues oldest first; dependency continuations/new work; scheduled discovery. Reserve no model to inspect an empty queue. Unresolved per-ticket holds do not block unrelated work after ownership is safely released. Do not promise starvation-free service under an infinite stream of higher-priority incidents; expose waiting age.

## 6 Scheduling and observability

Retain current event wakes and native ten-minute pickup. Observe the existing opt-in Cloudflare Workers Free timer independently. It dispatches trusted queue checks only; it never chooses a ticket or bypasses evidence. Deduplicate a shared time window. Every completed selection records its timestamp, outcome, source and next eligible work.

Health uses the same ten-minute cadence. Missing two expected check windows makes supervision `degraded` and records a deduplicated maintenance signal; this is a chosen operational alarm policy, not an AI work quota. It can detect a missed delivery but cannot guarantee recovery during a simultaneous GitHub and timer outage. Free quota exhaustion is surfaced without purchasing a plan.

Publish a sanitized `status.json` on `factory/activity`, with processing ownership separate from awaiting-deploy lifecycles, queue age, resource balances, provider scope/reset, typed holds, feature outcomes and production release. The app workboard reads a fixed-origin cached snapshot; no GitHub token reaches the browser. Show observed-at time and stale data explicitly. Keep billing-setting evidence private; publish only verified/unknown status.

## 7 Bugs found while using the app

First deliver a Report a problem form in the authenticated app. It opens a prefilled GitHub issue containing a structured symptom, reproduction, expected behavior, route category and release. The owner submits while authenticated to GitHub. The trusted issue author remains the authority: an app username or public label cannot authorize AI. The form shows the existing issue/ready list and distinguishes reporting from admission.

Then add automatic first-party observations for render errors, unhandled rejections and server internal errors. Store only bounded categories, route keys and server-stamped release in a dedicated PostgreSQL aggregate/outbox table; never store sessions, request bodies, payment details, full URLs, stack traces or arbitrary model instructions. Browser observations are untrusted hints.

A read-only collector endpoint, protected by a server-only intake secret, lets trusted main workflow code retrieve observations. The secret is scoped only to reading these aggregates, stored on Render and trusted GitHub main, and never supplied to PR/model jobs. Cursor progress is committed only after durable intake persistence. Read requests have no mutation side effect; replay is deduplicated by observation identity.

Match an observation to an approved fixed browser/API check on disposable data. Reproduce independently on current tested main before creating `factory-ready`. Unreproduced hints stay `awaiting_reproduction` without an AI invocation from arbitrary public input; the owner can supply a real issue contract through the manual path. Existing functional and monitor tickets preserve their trusted-origin checks. No claim is made that telemetry detects silent business errors outside explicit oracles; scheduled journeys and coverage expansion address those.

## 8 Weekly features and other lanes

One weekly planner action can continue within its resources after an invocation failure. Preserve the failed November reservation as history; link any allowed continuation to that action rather than deleting it. A count-only legacy grant does not prove unused resources: import trustworthy partial usage, retain unknown allocations, and reconcile before continuation. If reconciliation is impossible, an explicit recorded bounded resource authorization is required; otherwise that historical action stays held. Remove the one-turn business cap and one-failure-means-no-plan-for-the-week behavior. Keep structured validation, source/issue evidence, duplicate suppression, creation intents and parent/stage receipts.

Keep existing product-scope ceilings of at most one major and five minor proposals per week and at most five major stages unless the owner later changes product scope. These define planned deliverables, not model-attempt quotas. Empty proposals are a legitimate explicit outcome. Feature implementation tickets have accepted scopes and root allocations; publication or a new stage cannot manufacture extra retry allowance.

Dependency and discovery lanes use the same lifecycle engine, resource checks and typed recovery while retaining advisory validation, package provenance, held-fix tracking, synthetic data and replay protections. Remove daily sweep counts as resource gates; preserve scheduling cadence and unique action identities. A held dependency never becomes ready merely because an outside alert closes or a broad suite is green.

## 9 Deployments, monitoring and archives

Keep named `haideearus` approval on the production environment and the exact-current-main/CI/live-release checks. Supersede only a verifiably unstarted obsolete candidate. If approval races with cancellation, the old job must fail its current-main check before the hook. Once a hook intent exists, reconcile Render/live evidence instead of blindly repeating or assuming cancellation prevented deployment.

At cutover, enumerate every legacy waiting/in-flight deployment separately from active ticket workers. The legacy deploy workflow does not read the new ledger: schema rejection cannot stop it. Before resuming, require terminal evidence for every obsolete legacy candidate and reconcile all existing hook intents. Cancellation requests alone are insufficient.

Persist a release coverage manifest: candidate SHA, covered lifecycle IDs, each accepted criteria hash, reviewed merge, and its named behavioral witness. Candidate B may cover ticket A only if A's merge is in B's ancestry and its witness passes on B with no revert or skipped/stale evidence. Missing coverage leaves A awaiting verification rather than silently closing it. Shared CI/deploy/verification resource receipts settle once against `release:<B>`; ticket completion stores references. The same approved live-release proof can complete several covered tickets, each exactly once.

A healthy observation is not a shipped patch. Record `observed-recovered` separately from `completed` with reviewed merge and approved deployment. Automatically retire and rearm a recovered incident only with its required trusted completed observations; preserve its failed grants. Ambiguous or incompatible proof remains held without corrupting the active incident pointer.

Archive settled lifecycle payloads and terminal wake receipts to hash-referenced files in the same control branch before registry size limits obstruct operation. Root indices/tombstones prevent re-admission; required PR/merge/review evidence stays loadable. Do not delete audit history, unresolved grants or deployment intents. Bound artifacts to included storage and archive essential sanitized proof before expiry.

## 10 Acceptance and rollout

Every implementation task has a dedicated harness or app ticket, preserved failing/passing evidence where behavior changes, current-head CI and a fresh reviewer. Start disabled; shadow accounting runs under existing gates. Cut over only after cost evidence, runtime capability, selected resource profiles, schema migration, all-lane parity and recovery tests pass.

Demonstrate one automatic detection/report-to-repair sequence while another work item is active, a missed-event fallback, a provider wait/resume, a cancelled-worker continuation, a changed-main refresh, protected merge, next-ticket admission while deployment waits, named approval, verified live release and incident retirement. Observe a 12-24-hour PC-off window; quota waits are part of the evidence, not permission to buy capacity. Demonstrate an actual active-agent stop and retain the measured result.

M1 packaging remains distinct from building all stages: use existing valid end-to-end evidence, disclose human intervention, show the six required controls, and prepare the narrated video and A4 guide due 1 December 2026 at 23:59 campus time. M2 and winter operation require the later unattended sequence. The human log records setup work honestly; ordinary runtime decisions remain production deployment and destructive data decisions, with the additional-spending rule fixed at zero.

## 11 Sources and baseline anchors

- [Repository ownership and constraints](https://github.com/haideearus/cypress-realworld-app/blob/92c77a92785b80e1f0da750496e64df1d3b70f55/AGENTS.md).
- [Current usage limits and validation](https://github.com/haideearus/cypress-realworld-app/blob/92c77a92785b80e1f0da750496e64df1d3b70f55/scripts/factory/policy.cjs).
- [Ledger writer and CAS behavior](https://github.com/haideearus/cypress-realworld-app/blob/92c77a92785b80e1f0da750496e64df1d3b70f55/scripts/factory/github.cjs).
- [Five-cycle workflow](https://github.com/haideearus/cypress-realworld-app/blob/92c77a92785b80e1f0da750496e64df1d3b70f55/.github/workflows/factory-automatic.yml).
- [Weekly feature policy](https://github.com/haideearus/cypress-realworld-app/blob/92c77a92785b80e1f0da750496e64df1d3b70f55/docs/factory/WEEKLY-FEATURES.md).
- [Pinned action SDK and locked integrity](https://github.com/anthropics/claude-code-action/blob/4fa93a88de49bbef68b10eb15aabedf28ca0e1ed/bun.lock).
- [Claude plan support for Agent SDK and headless Claude Code](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan) and [authentication](https://code.claude.com/docs/en/authentication): as checked on 29 November 2026, subscription sign-in remains the included route. Do not switch to linked Console API credits or offer subscription credentials as an end-user AI service.
- [Claude usage accounting](https://code.claude.com/docs/en/agent-sdk/cost-tracking) and [CLI budget limitations](https://code.claude.com/docs/en/cli-reference).
- [Included subscription versus usage credits](https://support.claude.com/en/articles/12429409-manage-usage-credits-for-paid-claude-plans).
- [GitHub runner and storage billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions), [Render Free conditions](https://render.com/docs/free), [Neon Free limits](https://neon.com/docs/introduction/plans), [Workers Free limits](https://developers.cloudflare.com/workers/platform/limits/).
- The two supplied course PDFs govern milestone/control evidence. This specification preserves their named production gate, fresh-context review, cost cap, audit and kill-switch requirements.
