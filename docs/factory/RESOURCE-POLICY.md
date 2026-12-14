# Factory lifecycle runner quota

A run covers the full accepted ticket or action. Charge every attributable job that
started, including cancelled jobs, reruns, parallel CI, independent review and
cleanup. When jobs overlap, add their individual elapsed times. Issue edits,
provider resets and midnight do not renew an existing lifecycle's balance.

## Reservation and settlement

1. A new root selects and persists the digest and limits of a protected, installed
   profile. Without a profile, admission holds. Existing legacy or migrated roots
   keep their existing accounting until the approved cutover and reconciliation.
2. Before heavy work, reserve the sum of each expected job's GitHub timeout and its
   finite cleanup allowance. Keep the independent review reserve available for
   review. A retry needs a new grant from this same lifecycle. The supervision
   profile only admits controller triage.
3. Bind the grant to the exact workflow, pinned workflow source, head, request,
   platform run and attempt. Binding supports later reconciliation. Starting work
   separately requires a fresh protected check for the current head, stop state,
   current grant, unique run attribution and financial controls.
4. Settle once using the complete terminal job roster and verified intervals. Add
   started failures and cancellations to the usage. A missing, inconsistent or
   ambiguous interval retains the reservation. A verified job overrun holds new
   work on the root and preserves its evidence.
5. Record tokens separately for model-producing jobs. The journal records only
   SDK-reported observations and flags missing coverage. Valid stage output can
   complete with incomplete token coverage. Terminal timing and late token
   observation replays have separate identities.

Run `node scripts/factory/ticket-claude-usage.cjs --all` for current V3 ticket
totals from the public GitHub ledger, or pass specific issue numbers such as
`372 373`. The report distinguishes full, partial and unobserved model usage.
It makes no Claude calls.

A private JSON array at `FACTORY_PRIVATE_CLAUDE_OBSERVATIONS` can supplement
the ledger. Each row identifies the `lifecycleId`, `grantId`, `runId`,
`runAttempt` and `jobId`. Each `fiveHour` or `weekly` entry contains a
`before` and an `after` sample with `at`, `resetsAt` and `percent`.
Alternatively, an `sdkUsage` entry contains `before` and `after` samples
with `at` and the official SDK assistant `message` for `/usage`. Keep the
file private. The reader uses only the unscoped session and all-model weekly
meters. Missing, ambiguous, overlapping or cross-reset readings leave the
estimate unavailable. Other activity on the account can contribute to the
difference. Future automatic collection must bind both readings to the same
authorized credential and exact GitHub job. No collector is installed yet.
[Claude SDK usage report](https://code.claude.com/docs/en/agent-sdk/typescript#sdkusagereport)

The early SDK watchdog leaves its configured cleanup window. GitHub job-level
timeouts and the measured platform cancellation tail also need to fit the
protected bounds. A local SDK abort cannot measure when an already submitted
provider request actually stops.

## Claude usage for the complete run

New model-using lifecycles on an installed profile reserve $1.50 of estimated
Claude usage across all jobs. The estimate uses the SDK's API-equivalent
measurement and the existing included Claude Pro route. Model-free jobs use
runner time only. Store the model grant on the same ledger as the runner
reservation. Budget-aware tickets protect $0.30 of the same allowance for
independent review before allocating coding.

The pilot sets the SDK stop threshold 10% below each job's reservation. The
SDK checks the threshold after receiving a response, so actual measured usage
can exceed the reservation. Account for the reported usage and withhold further
model work when the run's balance is exhausted. An uncertain terminal estimate
retains at least the reserved amount. Retries and provider resets retain the
same run balance. The production SDK holds a pre-upgrade grant without a
Claude allowance before launching a model. [Claude SDK budget behavior](https://code.claude.com/docs/en/agent-sdk/agent-loop#budget-headroom)

The normal coding worker can make one continuation under the original job grant
and runner deadline. It holds a quarter of the coding grant for this path when
the grant is at least 0.60 estimated USD. It waits for the first SDK invocation
to end and screens the existing edits before extending the work. The observer
checks the combined usage before publication. Unknown continuation usage keeps
the original grant charged, and a provider pause still applies to the queue.
Exact one-use pilot authorizations cover a single SDK invocation.

The separate zero-cost policy still authorizes the included subscription route
and blocks paid usage. A new copy of that policy leaves the run balance intact.

## Native CI admission and evidence

Runner-time mode uses a lightweight read-only job to check the current ledger.
Only a matching allow decision for the exact run and attempt reaches the two
heavy jobs. The required verify job uses current-attempt markers from admission
and both heavy jobs. Workflow bytes, standard runner labels and declared job
timeouts are checked against a pinned blob. Legacy mode retains its existing
checks. Runner-time CI keeps failure output in job logs.

The protected controller binds a reserved route to the exact GitHub event, run
and attempt, then settles verified terminal intervals. It supports the event
listener and an owner-triggered exact-attempt repair. Full reruns need a separate
grant on the same lifecycle. A partial rerun cannot reuse earlier approval.
The reader treats skipped jobs as zero only when there is no runner, no step and
either absent timestamps or matching valid timestamps. GitHub can return a newer
PR head in a historical association. Settlement relies on the pinned run and
job execution SHAs.

A public isolated canary ran approved work, skipped denied or stale stubs
without runners, and reproduced the denial on a real partial rerun. Its
one-minute platform timeout reached terminal cancellation after 74 seconds.
The workload quota reserves the declared job timeout plus GitHub's documented
cancellation window and timestamp precision. Production runtime containment
still requires a watchdog and cleanup measurement with the actual execution
path.
[GitHub gate and timeout canary](https://github.com/haideearus/cypress-realworld-app/actions/runs/46311481345)
[GitHub cancellation behavior](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-cancellation)

## Selecting a live profile

Collect complete successful and unsuccessful lifecycle histories, identify
missing jobs and usage, and verify explicit timeout and cancellation bounds for
the selected workflow revisions. Include capacity proof for current standard,
public GitHub runners and current zero-spend controls. The calibration report
describes sample coverage and its digest. Production selection requires an
independently verified protected registry change. The registry currently contains
no profiles.

V3 publication claims the candidate head and CI envelope before changing any
refs. Squash merge holds the checked release envelope before its protected API
call. The exact merge receipt, squash parent and workflow blob establish the
release root and bind its reservation in one write. Evidence of an unsubmitted
or rejected merge closes that intent. Ambiguous outcomes remain held.

Owner stop persists its flag ahead of cancellation, prioritizes the active
worker, and retains reservations and slots. Known pending merge effects prevent
resume. The controller exercised all three lifecycle event types in a local
GitHub transport fixture. The live default branch has no V3 controller and the
live ledger is still legacy. Supervision accounting, the V3 review reader and
hosted delivery must be verified before cutover.

## Standard functional discovery

A version 3 fixed browser action uses the tested source revision and existing
UTC cadence to identify its lifecycle. Runner time for the browser and its
observer comes from one installed discovery profile. Neither job records model
tokens. The discovery phase continues to honor a Claude quota wait unless
its recorded scope and job profile prove this fixed model-free action. The
standard browser lane does not read the legacy daily or sweep-count gates.
A verified fixed assertion can fund one distinct application repair with the
installed ticket profile. The repair cites the detection receipt and uses the
same allowance through all its stages. Repeated sightings and recreated
issues cannot fund it again. The exploratory AI sweep still needs its version 3
transition.

## Dependency maintenance during cutover

Runner-time mode skips the legacy dependency jobs before a runner starts.
The CLI also checks the mode before reading legacy quota variables, binding
an event wake, reading alerts or preparing a legacy subscription worker.
The bot receiver checks the durable ledger even when the mode variable is
absent and rechecks it before binding a new wake receipt. Migration or an
owner stop leaves that receipt unbound. An admitted legacy workflow can finish its existing
lease through the finalizer, which requires a legacy ledger and verifies
ownership.

The old ticket, compatibility attempt and held-merge counts still apply to
the legacy dependency workflows. They supply no runner-time allowance.
Version 3 pickup can admit a verified ready alert repair already published
by the authorized dependency app. The immutable alert registry key and
the accepted package and fix identify the lifecycle. A replacement issue
or PR on that tracked scope holds for reconciliation beside the original
allowance. An index for the exact package and fix also prevents a recreated
registry key from drawing another allowance. Migration indexes a known legacy alert branch under its old
lifecycle, including when historical runner usage is unknown. A retained
legacy registry row also holds the same package and fix after a key change.
A deleted historical row needs separate trusted evidence to link it.

Pickup creates the lifecycle and its exact native CI reservation in one
ledger update, with the installed ticket profile and the review reserve.
It checks current protected main, the public repository, the allowlisted
dependency diff and exact ready issue before the update. The native gate
checks them again before heavy jobs can start. Verified job timings can
settle once after an issue edit. Review queues only when the latest
settled CI and the accepted dependency proposal pass the final check.

The local dispatcher can select a queued dependency review after eligible
owner work. Its model and credential-free observer job bounds must come
from installed authority. The reservation and send recheck exact native
CI and the original proposal. If the sender proves it did not send the
request, it returns the unused review time. The credential-free stage
entry point checks the bound run, job and latest CI again before producing
a bounded evidence receipt. A production incident found during the final
check takes priority over dependency review.

The local included-runtime adapter verifies the protected base checkout and
its exact candidate diff, then uses the remaining model-job deadline and a
read-only tool policy. The separate observer checks the bound job, proposal,
CI attempt, structured verdict and observed token events against the cost
policy. The observer log and lifecycle retain a result digest and bounded
token evidence. Incomplete token coverage stays visible without limiting
runner time or invalidating an otherwise verified verdict.

The controller can settle the exact job durations and observations together
with releasing the worker slot. A passing result advances the same proposal
to the merge queue only while its accepted issue and latest CI still match.
A request for changes, changed source, newer rerun or unavailable final
authorization leaves the ticket in review. Owner stop can reconcile the
exact terminal review and any available verified token observations without
advancing the ticket. When the workflow and runner timing are verified,
a missing verdict holds only the dependency ticket and frees the worker
slot. Unknown runner timing or workflow authority still holds the slot.
A successful review workflow missing its receipt keeps a pointer to the
original attempt. Protected pickup checks pending receipts in rotation
after eligible foreground work. A recovered observer receipt can record
tokens when main has moved. Only a current verified pass queues merge.
No model job runs again to recover a log.

A dependency reviewer reports a Claude quota wait from the included runtime.
A separate credential-free observer verifies the original successful CI,
the model job, and the wait and any partial token observations. A verified
quota marker whose log is delayed pauses model work until the original
receipt can be read. The owner preview identifies pending receipts separately
from clearable exact waits. If a log or its protected authority is unavailable,
the pending pause remains visible without inferring a reset. Exact receipt
recovery preserves the shared pause across owner stop. A verified reset
allows the same ticket to use its original runner-time balance. The owner
can clear an exact unknown reset. Newer owner clearance supersedes older
unknown observations, and two waits on one scope share one active pause.
Model-free stages remain eligible.

Fresh alert scan and publication, native Dependabot proposal admission,
reconciliation of replacement proposals and pre-cutover CI, typed
non-quota model failure recovery, the merge worker and verified resolution
remain open. The repository has no installed hosted review worker authority.
