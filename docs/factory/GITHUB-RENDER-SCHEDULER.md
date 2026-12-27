# V3 scheduler on GitHub and Render

GitHub schedules **Factory hosted clock** at minutes `03, 13, 23, 33, 43, 53`.
Its single job is always skipped. A signed `workflow_run.completed` notification
reaches the existing Render service through the factory sponsor GitHub App.
Render checks the exact protected `main` commit, the pinned clock workflow, the
first attempt, the skipped job's lack of a runner, and the empty artifact list
before it checks the queue. An idle window uses no Actions runner or artifacts.

The existing GitHub ledger manages the active slot and the whole-ticket
runner-time quota. The hosted supervisor may reconcile existing allocations.
It can dispatch or approve a runner only under the current window, included-only
policy, runtime qualification, and protected reservation. The scheduler calls no
model. Coding and independent review use the existing included Claude Pro path
and record token usage. The production deployment hold stays on.

## Stage the approved release

1. Register the reviewed clock workflow on protected `main` and verify its exact
   numeric workflow ID. Keep ordinary queue pickup off during the transport test.
2. Verify that the GitHub App installation `181647118` is scoped to the factory
   repository and has `Variables: read`. Verify that the same installation has
   `Issues: read` so the sponsor can find queued tickets. Check the registration
   for an existing webhook consumer before changing its URL. The quota App
   keeps its own key and existing deployment protection rules.
3. Use **Save only** in the existing Render service to stage the values below.
   Keep the policy bound to the reviewed release and its account evidence. They
   must show no Cloudflare service in use, GitHub's applicable spending controls,
   Render Free within the workspace's free allowance, and the existing Neon Free
   database and included Claude Pro settings.

   | Render variable                       | Expected value                                                                   |
   | ------------------------------------- | -------------------------------------------------------------------------------- |
   | `FACTORY_HOSTED_SUPERVISION_ENABLED`  | `true` for the owner-approved release                                            |
   | `FACTORY_GITHUB_CLOCK_WORKFLOW_ID`    | Numeric GitHub Actions ID of the new clock                                       |
   | `FACTORY_GITHUB_CLOCK_WEBHOOK_SECRET` | One dedicated random secret, also in the sponsor App's webhook settings          |
   | `FACTORY_HOSTED_ZERO_COST_POLICY`     | Current exact-release policy with `controls.cloudflare.status` set to `not-used` |
   | `FACTORY_HOSTED_PROTECTION_BINDING`   | Exact installed funded-supervision binding                                       |
   | `FACTORY_HOSTED_SPONSOR_PRIVATE_KEY`  | Existing scoped sponsor App private key                                          |
   | `FACTORY_HOSTED_QUOTA_PRIVATE_KEY`    | Existing scoped quota App private key                                            |

4. The owner manually deploys the reviewed exact commit. Verify the release on
   `/healthz` and database connectivity on `/readyz`. Point the sponsor App's
   webhook to `https://haide-software-factory.onrender.com/_factory/supervision/github-clock`,
   use JSON and TLS verification, and subscribe to **Workflow run** with the same
   webhook secret. Keep credentials inside the provider secret settings.

## Shared policy for V3 workers

After the changed workflows are qualified and the new protection bindings
installed, keep one authorization in the repository Actions variable
`FACTORY_SHARED_ZERO_COST_POLICY`. Include only the control statuses, dates and
fingerprints required by the cost guard. Keep tokens, provider credentials and
supporting account evidence private. Set `FACTORY_SHARED_ZERO_COST_POLICY_ENABLED`
to `true` after both hosts support this mode and a current policy for the exact
controller is available. The supervisor reads it again on each signed wake.
New V3 workflow runs use the same repository variable. An unusable shared value
holds new work. The original host-specific settings cover the transition before
shared mode is enabled.

Replace the shared value only after verifying the provider controls for that
revision. The readers enforce its existing expiry and continue to block paid
Claude paths. This removes duplicate policy updates and policy-only Render
deploys once installed. Automated verification of personal Claude Pro usage
credits and auto-reload is still needed for unattended renewal.

## Verify the hosted handoff

With pickup held, confirm a signed real clock delivery, its exact GitHub run,
and the Render decision. The HTTP `202` acknowledges intake in the running
process. Render's verified decision and the GitHub ledger establish what
actually happened. Verify that the clock assigned no runner and stored no
artifacts. After regular coding and review qualify and the release has current
cost evidence, prove one eligible ticket and a following ticket through the
protected queue with the workstation off. Check Stop, whole-ticket accounting,
independent review, and that Render still waits for the owner's deployment.

GitHub can delay or drop scheduled runs and does not automatically redeliver a
failed webhook. Render Free can cold-start slowly, so the first wake after idle
may miss GitHub's response deadline. Check the next scheduled delivery. Regular
ticks can keep the existing Render instance warm and consume workspace instance
hours. A single continuously running instance uses at most 744 hours in a
31-day month. Render documents 750 free workspace instance hours per month.
[GitHub schedule limits](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)
· [GitHub webhook delivery failures](https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries)
· [Render Free limits](https://render.com/docs/free#monthly-usage-limits)

## Stage the optional Neon clock fallback

The Neon relay sends a signed POST to the same Render service two minutes into
each existing GitHub clock window. Both sources use the same hosted supervisor
and durable reservation. The relay has no GitHub credentials or production
database access.

1. Verify the isolated Neon project's Free plan, supported Functions region,
   usage limits and no-payment configuration. Check Render's shared free hours,
   bandwidth and build controls. Keep ordinary pickup and deployment held.
2. Deploy `ops/neon-clock/relay.mjs` as a Neon Function using Node.js 24 in
   the isolated project. Create a **disabled** schedule trigger on `/schedule`
   with `5,15,25,35,45,55 * * * *` UTC. Set `FACTORY_NEON_TRIGGER_ID` to its
   exact ID. Set `FACTORY_HOSTED_NEON_CLOCK_SECRET` to a new random 64-character
   lowercase hex value through the provider's secret configuration.
3. Use **Save only** to stage the matching secret in Render. For the
   owner-approved exact code release, apply `FACTORY_HOSTED_NEON_CLOCK_ENABLED=true`
   alongside the existing hosted supervision settings. Keep the GitHub App
   signing secret separate. Verify Render's release and Neon readiness after
   deployment.
4. Let the Render service idle for more than 15 minutes, avoiding app health
   probes during that interval. Enable the Neon trigger and wait for a real
   scheduled occurrence. On both providers match the supported invocation ID
   and original UTC timestamp in the relay and receiver logs. Confirm the
   Render background decision is held and check for zero new runner allocations,
   artifacts or model calls. The relay does not retry an uncertain send into a
   later window. Keep the trigger disabled if its quota or transport is unverified.

[Neon scheduled triggers](https://neon.com/docs/compute/functions/triggers/schedule)
· [Neon Functions deployment](https://neon.com/docs/compute/functions/deploy)
· [Neon Free plan limits](https://neon.com/docs/introduction/plans)

## One active ordinary repair

The hosted scheduler and the pickup worker check the same bounded list of
ready owner issues. With broad ordinary pickup enabled, an admitted repair
gets its next eligible stage before a newly labeled issue, even if the new
candidate was created earlier. A reserved worker is still exclusive.

The coding worker can finish while its PR checks are running. That gap does
not release the repair's place. During CI the scheduler avoids a new model
worker, and an already requested pickup repeats the check. Accounting and
review evidence can still arrive. The queue checks all pages up to its limit
and holds if the set is incomplete or inconsistent.

A settled negative CI or protected review check can yield the turn. For
the review gate, match the claim, runner settlement, current attempt and
latest GitHub Actions check on the same commit. A failed gate grants no
merge authority. Skip that ticket in both selectors, so it cannot fund
another empty pickup while the same failure stands. Its PR, failure and
budget remain visible. A new attempt, an unverified outcome or a changed
run cannot release priority using the previous failure. A ready review or
merge has priority again. A ticket waiting for human deployment approval
does not occupy the repair slot. New admissions still require tested main.

This rule covers ordinary owner issues. The isolated qualification ticket,
manual pilot and explicitly staged handoff retain their own selection rules.
A queue turn cannot grant a capability or satisfy a protected check.

## Stage one model-free successor

The owner can opt into a single hosted handoff with compact JSON in the existing
`FACTORY_ORDINARY_PILOT_ISSUE` variable. A numeric value continues to select
one pilot. The object has the following fields:

- `version` must be `1`
- `predecessor` and `successor` are distinct positive ticket numbers
- `predecessorCriteriaHash` and `successorCriteriaHash` bind the accepted issue
  criteria
- `prior` contains `grantIds`, their exact canonical `grantsDigest`, and the
  predecessor's already measured `runnerMs` and approved `capMs`
- `expiresAt` is the authorization deadline in canonical UTC

Produce the variable with `JSON.stringify`. Keep broad pickup and external
pickup disabled and the production deployment hold enabled. The predecessor
keeps its existing scoped coding, independent review and first-main checks.
The handoff requires a preserved prior debit, passed review, exact protected
App squash, terminal first-main settlement, and an empty ledger slot. Only
the successor's first triage and companion settlement can run under this
scope. The remaining authorization must cover the configured triage, observer,
and companion runner ceilings before starting the successor.

The scoped App records an exact selector digest in the one-use funded pickup
claim, with expiry no later than its UTC window. The runner compares that
claim, run, nonce-derived funding stamp, and ledger at admission and before
dispatch. Use ledger Stop for immediate revocation of a running pickup.
Render also rechecks the live selector and deployment hold before protection
approval. After triage settles, a fresh explicit pilot authorization is
required for any coding or review on the successor.
