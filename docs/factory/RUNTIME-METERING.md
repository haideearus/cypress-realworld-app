# Included-runtime metering and checkpoints (P03)

Status: disabled source implementation. No live runtime capability is certified.
No live model call or capacity probe is performed by the `capability` command.
The checked-in readiness report stays `HOLD_RUNTIME_CAPABILITY`.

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

The installed `runtime-capabilities.json` registry is empty. Supplied booleans or
an inline evidence hash cannot enable the real SDK entry point. A protected,
hash-verified installed record must match the measured controller source closure
and SDK lock; the request separately binds its acceptance and effective tool policy.

A verified capability must establish all helper coverage, a finite measured
in-flight bound, interruption/stop behavior, checkpoint recovery and reset signals.
A zero or missing in-flight measurement is not permission to run. The stream check
alone is approximate and cannot prove a strict pre-request cap. Until the actual
bound and coverage are proven, do not activate this runtime or remove old limits.

A monotonic deadline derived from this stage's runner allocation also interrupts a
silent stream. Resource headroom is checked before another iterator turn and before
awaiting a receipt callback. These checks do not certify the actual SDK's request
admission or background tail; that proof is still required before activation.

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

## Remaining activation evidence

Local fixtures prove adapter behavior, not actual included capacity or strict
metering. An included-only capability probe still needs verified private no-cost
controls and separate owner authorization for that concrete probe. It must record
actual event/model/helper coverage, maximum in-flight usage, stop latency,
portable recovery and provider reset semantics. Keep unknowns explicit and collect
shadow data under existing gates. No numeric Pro token quota or percentage is
inferred from API-equivalent dollars.

The broker receives the expected setup digest as a fourth argument and verifies
those exact bytes and the entire trusted helper closure before importing local
modules. It uses the already-verified parsed setup. A changed setup or transitive
helper is rejected before the broker can initialize. The legacy preparer and the
disabled adapter both supply this pin.
