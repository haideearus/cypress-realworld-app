# Included-runtime metering and checkpoints (P03)

Regular coding and independent review require a current installed capability.
The `capability` command checks the local registry and performs zero model calls.

## Authentication and execution boundary

The official Claude Code SDK is pinned to `0.3.322` in `runtime-tools` with its
own npm lockfile. Its package integrity matches the inspected official Action
commit `4fa93a88de49bbef68b10eb15aabedf28ca0e1ed`. The SDK's required API/MCP/Zod
peer libraries are locked as dependencies; the factory never constructs the
Messages API client. Install this trusted tool directory with
`npm ci --ignore-scripts --no-audit --fund=false`; do not execute package scripts.

Official GitHub Action documentation supports personal subscription OAuth on Pro.
This personal factory retains that authentication route, subject to actual runtime
capability and account verification. It is not authorization to offer subscription
credentials as a third-party hosted model service. See
[official Action authentication](https://code.claude.com/docs/en/github-actions).

`createRuntime(trustedDependencies).runIncludedStage(request)` binds the proposed
stage interface to trusted policy, private account evidence, SDK transport and
collectors. The top-level `runIncludedStage` is also exported; without verified
private evidence and capability it holds before importing the SDK. A different
runtime or trusted controller/SDK-lock content invalidates the old cost-proof digest. Actual OAuth is compared with the
private proof fingerprint immediately before launch, after asynchronous preparation;
the same immutable credential and current nonexpired proof are used by the child and never goes into prompts,
receipts, preparers, Git write clients, deployers or public diagnostics.

The SDK child receives an explicit environment allowlist, a fresh private HOME
and configuration directory, no session persistence, no GitHub/deploy/database
credential, restricted settings and fixed tools. Coding has no shell; trusted jobs
must produce RED/GREEN evidence separately. Review is read-only with no coder
checkpoint/session. Planning has no tools. Discovery uses only the existing pinned
broker, a matching setup digest/head/grant/run, fixed helper hashes and known MCP
tool names; it keeps the existing sandbox contracts. Its credential stripping
remains in the broker. No candidate can supply an executable or arbitrary server.
File edits use path-scoped SDK auto-approval rules matching the trusted role,
with unlisted edits denied. The callback is an additional check, not the authority
for auto-approved tools. See [SDK permission flow](https://code.claude.com/docs/en/agent-sdk/permissions). Structured output is bounded,
scanned and sent to a private handler; existing collectors must validate its schema
and domain semantics before publication.

The four workflows record readiness only. They still use the old execution route
and its old-mode limits; P06/P10 must bind v3 grants to actual execution and preserve
all lane protections. This deliberately avoids launching a replacement before a
selected resource policy and trusted stage authority exist. No live-mode toggle or
fallback is added here. Actual cutover remains P17.

## Canonical usage receipts

`normalizeUsage({event,scope,seen})` counts fresh input, output, cache read and cache
write tokens separately. Repeated assistant parts share their message identity;
per-model cumulative results replace previously covered totals. Main and auxiliary
model totals combine without adding thinking or cache TTL subtotals twice. Snapshot
replays cannot publish another delta under the same event identity. A changed scope,
changed event payload or decreasing cumulative counter is held for reconciliation.

Receipts contain hashed session/event identities, source digests and resource
deltas, never prompts, transcript text, tool arguments or account-control evidence.
The trusted parent must persist and deduplicate their event identities. A missing
field is unknown. Crash/startup zero totals do not erase earlier observed usage.
A final omitting any known model remains incomplete. Stopping or losing the stream
retains the allocation. Even complete token usage does not release unmeasured
runner allocation; P04/P05 need terminal trusted runner receipts before settlement.

The inspected SDK types explicitly exclude helpers outside its query pipeline,
including permission classification and token-count probes, from `modelUsage`.
Its totals are estimates, not a bill. An unverified helper path keeps coverage
incomplete. `maxBudgetUsd` is not used as the resource or billing authority: it can
overshoot and does not span a resumed whole lifecycle. See
[official usage accounting](https://code.claude.com/docs/en/agent-sdk/cost-tracking),
[SDK field reference](https://code.claude.com/docs/en/agent-sdk/typescript) and
[CLI limits](https://code.claude.com/docs/en/cli-reference).

The registry can retain former issue-scoped pilots. These do not qualify the
regular roles. A protected, hash-verified installed record must match the measured
controller source closure and SDK lock. The request separately binds its
acceptance and effective tool policy.

The lifecycle quota is cumulative runner time. The stage watchdog stops the
model stream when its monotonic work window expires and leaves the measured
cleanup reserve inside the stage's allocation. GitHub job limits remain the
outer containment boundary. Only terminal job evidence can release time in the
ledger. An abort documents the local stop and leaves any provider-side tail unknown.

The v2 runtime capability requires a positive measured cleanup window, verified
interruption, checkpoint recovery and supported provider reset handling. The
capability may record unknown helper coverage. In that case the provider's complete
reported counters are retained as observations, and the receipt flags the broader
coverage gap. An absent or inconsistent terminal report still holds the stage.

Provider rejection parks the same grant/root with its reservation retained. Only
a real active-session reset for an applicable included quota window becomes
`nextEligibleAt`; overage/foreign/unknown signals never authorize resumption. An
SDK internal retry or conversation reset stops and holds the same allocation. Otherwise display
`QUOTA_RESET_UNKNOWN`. Never purchase credits, recharge, retry internally or run a
model just to check capacity. An unexpected overage signal stops the stage.

## Portable checkpoints

`createCheckpointStore({directory,scan})` binds `saveCheckpoint` and
`restoreCheckpoint` to trusted storage outside candidate control. A checkpoint
contains an exact-base regular-text patch, bounded test-evidence references and
structured progress only. No transcript or resume session is retained. Both save
and restore scan the payload; refs bind the source grant/root, stage, controller version, accepted criteria,
effective tool policy, base, head and digest. File records have exact schemas and
must obey the originating role's edit scope. Save and restore apply the same
serialized byte ceiling.
A dirty checkout, mismatch, tampered file, symlink, failed scan or unsupported scope
holds restoration before applying files. The trusted checkout adapter owns clean
base verification and applying the validated patch without model credentials.
Unsupported checkpoint scope must replay the last durable stage on the same balance;
it never authorizes a replacement allowance.

## Capped coding recovery

For ordinary version 2 coding with at least 600,000 estimated microdollars left
in the grant, the first query can use three quarters of its estimate. If the
SDK stops that query at its budget, the controller requires a clean shutdown,
a complete terminal estimate, a valid patch and time on the original job clock.
The threshold for a second session is half the reserved quarter. Its limit is
the original grant minus the first reported charge. For example, a 1,200,000
grant with an observed 840,000 charge leaves 360,000. These estimates track
included subscription usage. The additional spending allowance remains $0.

The controller saves the scoped patch outside the working copy. It scans the
unescaped contents of every changed file and the serialized record on save
and restore. A fresh index uses only the stage's local Git objects and the same
sparse checkout paths. The process needs no remote or additional downloads.
It checks the restored changes against the exact base commit, reconstructs the
issue input and starts with an empty output folder.
It rechecks ownership, Stop, ticket eligibility, current main and the deadline.
The second session has a new session ID. It gets no transcript or previous test
results. A failed scan or stale source prevents continuation. Only a completed
candidate with both usage receipts within the grant may move to verification.

Inspect the observer's ordinary coding receipt for `progress`. It includes the
checkpoint reference, first limit and remaining estimate. The two session
finals are checked against the grant. Legacy receipts remain readable. A saved
reference cannot grant a new allowance. The older portable checkpoint interface
also checks the originating and current grants separately.

This recovery happens inside the same funded job. A cancelled runner can lose
its temporary files. This change does not install durable cross-run patch
storage, permit a second first-pass pilot, or allow a retry after an incomplete
terminal estimate. The independent reviewer still sees only the candidate.

### Subscription window observations

A successful capped coding session may carry `includedWindow` when the SDK
provides a future reset for an applicable five-hour, seven-day or Sonnet window.
The observer checks the session digest, timing and supported window. No account
text, credential or transcript is retained. An allowed or warning event can
document the reset signal. Only a verified rejection can create a provider wait.
Unknown timing stays unknown. The factory never spends calls to exhaust a quota.

Keep the qualification pending when any live observation is missing. Simulated
tests and the model-free SDK report do not authorize a registry edit or change
ticket status. Preserve the observed job URL, commit, grant, authenticated
observer packet and settlement for independent verification.

## Remaining activation evidence

1. With automatic pickup and merging paused and the deployment hold on, run
   **Factory V3 no-inference runtime qualification → Run workflow → main** once from the owner
   account. The first attempt runs the code, review and checkpoint fixtures on
   GitHub's standard runner. It measures initialization, normal close and abort
   for the locked SDK in a private directory and isolated Linux network
   namespace. The probe sends no prompt and receives no model credential.
2. Record the successful run URL and the JSON observation from the job log. It
   includes the exact commit, controller and SDK lock digests, and measured
   cleanup times. `HOLD_RUNTIME_CAPABILITY` is the expected qualification value
   after this model-free run.
3. Use a separately authorized and funded issue-scoped trial on that controller
   revision to collect live evidence for Claude Pro coding and independent
   review. Record the exact protected jobs and terminal receipts, the job
   deadline and cleanup, the interruption and checkpoint continuation on the
   original allowance, and the handling of an authentic provider reset signal.
   Keep any unresolved observation pending until evidence is available.
4. Have an independent reviewer verify the evidence before preparing the
   protected registry update for the two regular roles. Check the reviewed
   checkout with `node scripts/factory/model-runtime.cjs capability`. Require
   `reason: READY` and both `roles.code` and `roles.review` true. Pickup is a later
   activation step.

The broker receives the expected setup digest as a fourth argument and verifies
those exact bytes and the entire trusted helper closure before importing local
modules. It uses the already-verified parsed setup. A changed setup or transitive
helper is rejected before the broker can initialize. The legacy preparer and the
disabled adapter both supply this pin.
