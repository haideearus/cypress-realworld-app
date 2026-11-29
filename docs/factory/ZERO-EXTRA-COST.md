# Zero additional cost policy and account evidence

The owner authorized staged implementation on 29 November 2026 and confirmed:
**keep the existing Claude Pro subscription; incremental monetary allowance USD 0**.
No metered model API, usage credit purchase, extra usage, auto-reload, paid fallback,
larger runner, hosting/database/timer upgrade or paid telemetry is authorized.
This policy does not certify the existing accounts' billing settings.

## Required private verification receipts

Do not commit account screenshots, balances, usage percentages, budget observations,
payment details, control-setting observations or owner billing replies. Verification
records stay in the private operator evidence store; publish the required policy
and gate definitions only. This document makes no current account-setting claims.

| Service | Required private proof before activation | Public enforcement requirement |
| --- | --- | --- |
| Claude Pro | Included subscription route, disabled paid extra usage/credits/reload, selected included models, effective token/account binding and expiry | Subscription only; reject all paid credentials/routes, credits and reload |
| GitHub Actions | Public standard-runner eligibility, actual paid-usage blocking controls, artifact/cache/storage capacity and settings scope | No paid runner/capacity; hold on unavailable included allocation |
| Render | Actual service/workspace plan, preview/auto-deploy configuration, build/bandwidth allowances and overage stop behavior | No paid preview, build/deploy capacity or upgrade |
| Neon | Actual project plan, storage/compute/transfer allowance and stop/overage behavior | No paid upgrade/capacity; tests use disposable local data |
| Optional Cloudflare timer | Installation and current Workers Free plan/limits/reset behavior | Keep disabled until verified free and source-bound |

Missing required proof produces `HOLD_COST_CONFIGURATION`. A public policy document,
budget alert or account label alone is not the private proof. Available provider
plugins do not establish account billing controls and must not be connected or
granted new access merely to bypass this requirement.

## What can proceed now

Local documentation, source changes, credential-free fixtures, dependency downloads
from official free registries, local tests and an independent read-only review can
proceed. They must not invoke a model provider, production, a new paid service or
the factory's live dispatch path. Unlabeled maintenance issue drafts and PR bodies
can be prepared locally. Before publishing, inspect all event triggers and prove
the publication cannot cause unverified incremental charges, including external
Render PR previews or automatic deployments. A GitHub spend block does not certify
Render. Unlabeled maintenance issues may be published only after confirming their
event path cannot dispatch a model and uses the verified free GitHub controls.

Missing required evidence is `HOLD_COST_CONFIGURATION`, not a zero value, approval,
an unlimited mode or a reason to buy capacity. Keep the installed factory's state
unchanged during baseline work; this does not certify the cost of its existing
independent runs. No new model run, workflow dispatch or deploy was requested for
Stage 0. An owner stop remains authoritative and cannot be cleared by a quota reset.

## What later guards must enforce

P01 adds one default-deny cost boundary to every model entry point, preserving
existing credential/tool restrictions. P03 proves actual subscription runtime
metering and interruption; P04 selects measured lifecycle resource profiles.
Model/provider credentials and actual account settings are separate facts: OAuth
alone does not prove paid extra usage is disabled. API-equivalent estimated dollars
are not an invoice; `--max-budget-usd 0` would not implement the requested policy.

For every required service, retain an observation time, exact plan/control scope,
verification status, source/evidence reference and digest. Invalidate activation
eligibility on relevant settings/runtime drift. A budget alert does not count as a
hard stop. Unknown provider reset remains unknown; no paid or speculative model
probe is allowed to check capacity.

## Current primary references

- [Claude subscription/headless usage](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)
  and [authentication](https://code.claude.com/docs/en/authentication): preserve the included subscription route; never substitute Console API credits.
- [Claude usage credits](https://support.claude.com/en/articles/12429409-manage-usage-credits-for-paid-claude-plans): verify disabled paid-credit/extra-usage paths in the actual account.
- [GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions)
  and [budgets](https://docs.github.com/en/billing/how-tos/set-up-budgets): public standard-runner and storage billing differ.
- [Render Free](https://render.com/docs/free), [Neon Free](https://neon.com/docs/introduction/plans),
  [Workers limits](https://developers.cloudflare.com/workers/platform/limits/): verify current free allowance and stop/suspension behavior before activation.

References describe provider policy, not the owner's current account configuration.
