# Safe functional discovery

This workflow runs checked-in browser assertions against a disposable copy of the
application with a synthetic database. It checks sign-in and its accessible
field labels, navigation between Home and Settings, opening Settings, Settings
form validation, saving and reloading Settings, bank-account onboarding, the
Everyone/Friends/Mine feed tabs, the new transaction form, and Notifications.
It runs with zero model calls against the disposable app.

The transaction form check finds a seeded recipient and verifies that the request
and payment controls are disabled for missing values and enabled with valid
values. The check ends before submission. Notifications checks use seeded
unread like and comment items for the populated view and a fixed empty
response for the empty view. The short suite leaves notification state alone.

The Settings persistence check creates its own synthetic user. It changes the
first name through the form, checks that the save succeeds, then starts a
fresh session and verifies the saved name appears in Settings. A simulated bank
account list keeps onboarding outside this scenario.

The onboarding check creates a fresh synthetic user on loopback for each attempt.
It simulates one rejected GraphQL save and expects the form to remain open with a
visible error. A second save uses the disposable database. The check signs out,
signs in again, and verifies that the account is listed and the wizard stays
closed. Other account-changing browser requests remain blocked.

The runner reports a confirmed failure only when the same approved named
assertion fails in two browser runs on the same checkout. When several checks
fail, the runner selects one repeated assertion in the suite's fixed order.
The summary shows a check as passed only when it passed both runs, or the suite
passed on the first run. Other failed checks remain unconfirmed in the summary.
Installation, application startup, browser errors, unknown failures, and a
failure with no reproduced assertion are inconclusive. The published issue
identifies the fixed check and assertion IDs, the trusted run, and its commit.

The publisher verifies the current main revision and uses a separate functional
incident registry with one open incident and the existing daily publication
bound. A repeat failure reuses the open incident. A different failed assertion
keeps the previous incident active unless its own check passed in both browser
runs. That recovery can proceed while the new finding waits for the slot. If a closed issue's
incident still has no healthy observation, it can continue to hold the slot.
Inspect the earlier issue and browser outcomes before relying on publication of
another finding. The production monitor keeps its own incident slot. Event
pickup verifies the finished source workflow, successful browser and publisher
steps, issue text, and retained incident before repair admission.

## Runner-time standard browser checks

The local version 3 controller can admit the standard checks after eligible
foreground work and after exact CI on protected main. The existing 02:12 and
14:12 UTC cadence identifies one action per tested revision and cadence slot.
The action uses the installed discovery runner profile and shares the factory
worker slot. It requires verified zero-cost controls and no Claude credential.
A Claude quota wait leaves an eligible model-free check available.

A protected browser job uses the fixed disposable test suite and checks the
current revision, worker ownership, stop, and runner deadline before each
attempt. A run dispatched before the cadence advances can finish on its
original grant. The separately authorized observer validates the same bound
result. Exact terminal job timing settles on the original action. A verified
result records healthy, confirmed failure, or inconclusive. Exact timing with
no trusted result records an unavailable result and releases the slot without
recording a finding. Incomplete timing keeps the reservation held.

The local controller links a verified current-main failure to a ready repair
issue. It persists the issue intent before the request. A lost response can
recover the exact bot-authored issue and keeps the request from repeating.
The controller can add the issue to the ready list while another ticket owns
the worker. It waits for the slot and eligible owner work before admission.
Both triage jobs verify the exact issue and archived finding before code
queues. A finding gets one repair allowance. Repeated scans or a recreated
issue reuse its scope. Closing an issue alone gives no authority to fund a
recurrence.

Hosted job wiring before setup, extended weekly coverage, event-driven
handoffs and hosted issue publication and pickup still need verification.
The dedicated legacy CLI holds when it sees a version 3 ledger. The browser
check inside native app CI stays on its existing CI reservation.

### Hosted standard browser qualification

The existing GitHub or Neon clock can wake Render to qualify one standard
browser run on an exact protected main commit with passing main CI. The
owner-controlled `FACTORY_FUNCTIONAL_DISCOVERY_QUALIFICATION` variable is a
JSON object with `version` 1, the full `head` SHA, the existing UTC
`cadence` identifier such as `2026-12-10T0212Z`, and canonical UTC
`expiresAt`. Keep ordinary and external pickup disabled, the ordinary
pilot and observation-trial selectors empty, and the production deployment
hold enabled. Enable the factory, automation and functional discovery after
the exact reviewed controller deployment, matching funded-workflow binding,
and current zero-cost evidence are in place.

The funded pickup uses the existing supervision profile and reserves up to
600,999 milliseconds on that ledger. The qualification root separately
reserves 2,402,997 milliseconds for the standard browser,
independent observer and metered completion job. The reservation uses the
native 15, 8 and 2 minute job ceilings and the existing per-job cancellation
allowance. One fresh pickup and its qualification reserve up to 3,003,996
milliseconds across both ledgers. Inspect both sets of terminal job
intervals and the observer verdict before selecting a regular hosted
discovery profile. [Calibration record](evidence/functional-qualification.json) · [Measured native CI job](https://github.com/haideearus/cypress-realworld-app/actions/runs/48614721115/job/149396315557)

The qualification stores its verdict on a distinct lifecycle. The verdict
cannot publish an issue or admit a repair. Successful, confirmed-failure and
held outcomes all prevent another automatic start for the same scope. Clear the
selector after settlement. Ledger Stop remains the immediate revoke control.

## Weekly full browser regression

The Sunday 07:20 Europe/Bucharest run adds these cases to the regular suite.
Each attempt gets a fresh disposable database and avatar fixture:

- Send a synthetic request, match the recipient notification to that request,
  accept it, and verify both balance changes.
- Repeat with a fresh request and decline it. Both balances should stay at
  their starting values.
- Comment on a synthetic transaction, reload, and verify the comment persists.
- Upload a small PNG, reload the profile, and verify the saved image loads.
  The production storage adapter talks to a temporary loopback S3 fixture.
- Send a demo payment, then verify the balance, transaction history and
  recipient notification in fresh browser sessions.
- Mark a notification read and verify it stays read after signing in again.
- Apply date and amount filters on a narrow screen. Verify the matching feed,
  empty state and restored results after clearing the filters.
- Delete the last demo bank account and verify the list and onboarding after
  signing in again.

To preview the full suite, tick **Include the full weekly browser suite** and
keep the preview box checked. Normal checks still
run on their usual events. While a weekly issue is active, those events also
run the full suite to verify recovery promptly. A short run cannot mark a
weekly issue as recovered.

A matching named failure can enter the existing `factory-ready` lane. The
publisher keeps the existing one active incident and daily limit. The weekly
runner needs no model session, live account, or cloud storage.

## Preview and activation

1. After the implementation passes protected review and post-merge CI, open
   **Actions → Safe functional discovery → Run workflow** on `main`. Leave
   **Run the approved checks without publishing a ticket** checked.
2. Inspect the **browser** and **publish** jobs. Expect `outcome=preview`,
   `modelCalls=0`, and a result of `healthy`, `confirmed_failure`, or
   `inconclusive`. A preview creates no ticket or incident receipt.
3. Check that the preview is healthy or confirmed the expected assertion before
   allowing publication. With `FACTORY_FUNCTIONAL_DISCOVERY_ENABLED=true`, the
   02:12 and 14:12 UTC schedules and eligible **Factory CI** completions run the
   approved checks and can publish a finding. A fresh owner-dispatched run with
   the checkbox unchecked uses the same incident limits.

The CI trigger verifies a first, successful **Factory CI / verify** job from a
same-repository push to the current `main` commit. It accepts CI initiated by the
owner or the verified factory GitHub App. Look for **Verify functional discovery CI trigger** in the browser job. Publication checks that the tested commit is
still current, and pickup requires the retained passing trigger proof.
Periodic checks can still find regressions with no recent merge. GitHub can
delay or drop a scheduled start. [GitHub schedule behavior](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)

## Browser failures from exploratory sweeps

An eligible completed **Proactive app discovery** sweep can hand one exact
browser assertion to this workflow. It verifies the sweep and artifact on
current `main` and runs the matching fixed check twice with fresh synthetic
data. The current mappings cover invalid email, required email, required first
name, and the empty Notifications view. A candidate that passes on either replay
or fails differently remains in the sweep evidence. A confirmed match uses the
same functional incident slot and deduplication as a scheduled check. Other
leads stay in the sweep report, including those that could not publish while a
different incident was active.

**Proactive app discovery** and **Verified discovery finding intake** have
separate activation controls. Event pickup and the factory switches control the
repair of a published browser ticket. CI, independent review, protected merge,
and named production approval apply. [Verified app repair closure](TICKET-CLOSURE.md)
closes an eligible repair after the approved release is verified in production.
A subsequent healthy observation can then release the incident slot.
