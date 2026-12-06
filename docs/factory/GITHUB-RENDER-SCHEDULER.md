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
   repository and has `Variables: read`. Check the registration for an existing
   webhook consumer before changing its URL. The quota App keeps its own key and
   existing deployment protection rules.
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
