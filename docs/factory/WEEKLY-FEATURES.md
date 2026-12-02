# Weekly AI features

## Runner-time planner under development

The November 23 planner attempt reported two turns and the legacy one-turn
limit rejected it before publication. The week retained its blocked reservation.
Historical weekly actions with unknown usage hold as USAGE_UNAVAILABLE in the
version 3 continuation controller. They cannot draw a fresh allocation.

The local runner-time adapter calls the included subscription runtime under a
planner grant. It tracks model token observations and accepts structured output
with more than one turn when it fits the runner-time allowance. A valid empty
proposal list reports PLAN_NO_PROPOSALS. Invalid output and model failures have
separate outcomes. After a verified terminal failure, the completion controller
records the runner time and can queue the same funded root after backoff.
Continuation rechecks the protected main head at selection and reservation.
An authenticated pickup can move an eligible action to verified current-main
CI within the same Bucharest week. It keeps the original allocation, runner
time, token observations, grants and any retry delay. A previous attempt must
be proven unsent or have a protected settlement. If main changes before a
retry is sent, only its original sender can release an already armed
reservation using exact proof that it never made the request. The ledger verifies
the week before sending its ref update. The runtime verifies the week again
immediately before starting the model query.

The shared pickup controller can admit one funded planning action per Bucharest
week when version 3 feature planning is enabled. It considers eligible admitted
app work first, defers for an active production incident, and requires the
installed planner profile and passing verification on the protected main head.
Repeated schedule and timer wakes use the same root. When the planner worker
authority is unavailable, the action remains queued without reserving the slot.
Disabling weekly planning can return an unarmed grant while preserving the
action and its earlier usage.

The local protected child now has a planner and a separate read-only
observer. The planner binds the exact runner job and leaves cleanup headroom.
The observer checks the runner job identities, token observations and cost
evidence. It verifies the quoted source and deduplicates proposed work before
returning a structured result. A failed model result can retain its observed
tokens without producing proposals.

The local completion controller reads the observer's exact terminal job log
and matches its digest to a bounded result furnished separately. The log
carries the digest only. A matching result can settle runner time and token
observations and record a proposal or empty outcome on the weekly root.
Duplicates leave the original receipt in place. Missing or mismatched results
can account for exact runner time while leaving the worker held. A verified
successful result from an obsolete revision or a closed week settles time and
tokens and frees the slot. Its receipt preserves a digest and the reason,
while proposal text gets no publication authority.

The local runner-time publisher imports proposals only from the verified
weekly receipt. It preserves existing registry records and records an issue
intent before creation. A replay can recover the exact bot-created issue
after a lost response. A linked major parent can continue after main advances.
A following stage requires the exact predecessor merge, an approved deployment
of that commit, and live verification that production serves it.

The local shared controller admits an exact ready issue from that registry
after eligible admitted owner work. It requires current protected main CI and
an installed runner-time ticket profile with triage bounds. One proposal stage
gets one ticket allocation. A copied, edited, or recreated issue cannot open
another allocation for that stage. A separate read-only observer checks the
same issue before code can queue. If scope changes before dispatch is sent,
the sender can release its exact unsent reservation and preserve prior usage.
A missing response after a dispatch request keeps its reservation for
reconciliation.

Owner stop and the local completion listener can settle an exact bound or
lost-response planner attempt. An incomplete job roster keeps the slot held.
With exact terminal timing, settlement frees the slot and keeps the stop
enabled and the original weekly allowance. The listener can record token
observations if the protected observer result is available and verifies at
settlement. A cancelled run without that evidence records missing token
coverage. A stopped result cannot authorize proposal publication. Explicit
resume still requires available runner time, the current week and protected
source evidence to start another attempt on that root. A result that arrives
only after the stop receipt was recorded cannot yet supplement that receipt.

Hosted worker and publication wiring, protected delivery of the result bytes,
and live acceptance remain pending.
The following sections describe the installed legacy lane.
[November planner attempt](https://github.com/haideearus/cypress-realworld-app/actions/runs/46051615526/job/140684265811)

The feature workflow starts off. `FACTORY_FEATURE_MODE` is unset or `off` by
default. The feature switch governs publication and new feature model steps.
Main CI, independent review, protected merge, and named human Render approval
apply to every implementation PR.

## Rollout

1. Dispatch **Weekly AI features** on `main` with **preview**. This job has
   read-only permissions and receives no model credential. It shows the pilot
   candidate and the current Bucharest week's planned, merged, and deployed
   counts. Merge counts come from the usage ledger. Deployment counts reflect
   completed bot closures from the approved production release path.
2. When the usual factory controls are on and current main CI is green, set
   `FACTORY_FEATURE_MODE=pilot` and dispatch **pilot**. This can publish one
   minor amount-filter accessibility feature from a checked repository
   observation. If a job is active, the pilot waits for its slot to clear.
   The pilot uses no model to plan the issue. Automatic factory pickup uses
   the existing metered coding and review jobs for implementation.
3. Follow the pilot through the exact-head review, protected merge, named Render
   approval and verified issue closure. Check the Claude Pro account Usage page
   across the five-hour and weekly windows with Usage Credits off. Review GitHub
   job-token headroom during busy windows before switching to `live`.
4. Switch to `live` to let the planner choose across ordinary demo-app features.
   Each proposed user problem needs a matching excerpt from the tested app source
   or a maintainer-authored issue. Validate the pilot and provider action end to
   end before enabling live planning.

## Scheduling and limits

In `live` mode the workflow requests a turn at 11:04 and 17:04 Europe/Bucharest.
Each Monday-to-Sunday Bucharest week permits one Claude Pro planning reservation,
including failed, cancelled, and empty runs. The planner has one constrained
structured-output turn and no tools. Its reservation consumes the shared
daily budget and one model slot until settled. Scheduled pickup can release an
abandoned reservation after confirming the exact producing attempt is terminal.
The direct stop cancels the planner alongside the existing model workflows and
keeps the metering record.

A scheduled request or an explicit pilot is recorded in the usage ledger
without reserving Claude. One turn can wait at a time, and any active job and
pending merge reconciliation can finish. If a production incident is active,
its verified repair can take the next slot. The feature turn stays waiting.
Otherwise new automatic app repairs, dependency admissions and discovery sweeps
yield to the feature turn. Verified completion events recheck it on the current
`main`, and the next schedule provides a fallback. A turn expires after 24
hours if no run can handle it.

A turn can reserve the weekly planner, advance one publication, or select an
already-ready feature issue. When an issue is ready, Automatic factory gives it
the next eligible pickup. The existing daily limit and current-main CI still
apply. If GitHub headroom is too low, the turn records a later eligibility time
and routine work can proceed. The controller retains a quarter of observed
GitHub quota and defers within a minute of reset. If a selector stops during
verification, its five-minute priority claim expires while the turn stays
recorded for a later check.

Switching feature mode off pauses new feature steps and fresh feature merges.
Already-admitted feature code and review retain their normal slot and exact
evidence checks. Recorded merge intents still reconcile through the existing
read-and-confirm path.

## Issue and stage lifecycle

A plan can contain up to one major and five minor improvements. Duplicates
against durable planned titles, matching evidence, or open issue titles are
held. A major has an unqueued tracking parent and up to five native GitHub
sub-issues. Those stages count toward the single major and become ready in
order, one at a time, after the preceding stage merges. A stage already in
progress can carry across weeks. Unstarted proposed work ages out after its
planning week.

The publication registry lives on `factory/features`. Each issue create has
a durable intent before the GitHub call. If the response is lost, the next
run will adopt an exact matching bot issue and leave the intent held when the
result cannot be established. A feature receives `factory-ready` only after
the saved issue identity and, for majors, the parent relationship have been
verified. If an issue event gets ahead of the final ready receipt, the normal
Automatic factory schedule checks it again. Leave the immutable issue title,
criteria and origin marker intact.

Production closure checks both the reviewed merge and the approved healthy
live release. A major parent closes only after all linked stages have trusted
completion evidence and the same live release still covers them. A later edit
affecting a prior stage's verified paths can hold automatic parent closure for
review. Recorded queue and rollout summaries make the planned, merged and
deployed outcomes independently visible.
