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

| Service                   | Required private proof before activation                                                                                                    | Public enforcement requirement                                            |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Claude Pro                | Included subscription route, disabled paid extra usage/credits/reload, selected included models, effective token/account binding and expiry | Subscription only; reject all paid credentials/routes, credits and reload |
| GitHub Actions            | Public standard-runner eligibility, actual paid-usage blocking controls, artifact/cache/storage capacity and settings scope                 | No paid runner/capacity; hold on unavailable included allocation          |
| Render                    | Actual service/workspace plan, preview/auto-deploy configuration, build/bandwidth allowances and overage stop behavior                      | No paid preview, build/deploy capacity or upgrade                         |
| Neon                      | Actual project plan, storage/compute/transfer allowance and stop/overage behavior                                                           | No paid upgrade/capacity; tests use disposable local data                 |
| Optional Cloudflare timer | Installation and current Workers Free plan/limits/reset behavior                                                                            | Keep disabled until verified free and source-bound                        |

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

## Stage 1 guard contract

Maintenance issue: [#337](https://github.com/haideearus/cypress-realworld-app/issues/337).
`scripts/factory/cost-guard.cjs` validates private evidence before preparation and
again immediately before each actual model action in app code/review, discovery
and weekly planning. Missing evidence fails closed. Existing count and resource
rules, scanner, independent review and named production gate remain separate.

The private JSON is supplied only to those trusted guard steps as the Actions
secret `FACTORY_ZERO_COST_POLICY`. Reusable callers pass it explicitly; no App key
or write credential is added to model jobs. It is not a repository variable,
candidate file, model input, workflow output or public artifact. The existing
model step alone still receives `CLAUDE_CODE_OAUTH_TOKEN`; preflight receives none.
The model action itself remains subscription-token-only. No real private receipt
or new secret is created by this source change.

The guard's `assertZeroCostConfig({env, services, requiresModel, now})` returns only
`{verified, policyDigest}`. Its CLI is a credential-free preflight; actual provider
authentication stays inside the existing action. `requiresModel: true` additionally
requires a nonempty subscription token when used by an actual model launcher.
`now` defaults to the real clock; deterministic fixtures inject a timestamp.

Private receipt schema (all actual account observations stay private):

- `version: 1`, numeric `additionalSpendUsd: 0`;
- UTC millisecond ISO `verifiedAt` and `validUntil`, neither future verification
  nor an expired validity window;
- `executionPolicyDigest`, bound to repository, included subscription route,
  approved model, standard public runner and pinned action runtime;
- exactly the `claude`, `github`, `render`, `neon`, `cloudflare` controls;
- required services have `status: verified` and an opaque SHA-256
  `evidenceDigest` referencing genuine private proof;
- Claude requires `route: subscription-oauth`, `extraUsage: false`, `usageCredits: false`, `creditPurchases: false`,
  `autoReload: false`; GitHub requires `runner: github-standard-public` and
  `paidUsageBlocked: true`;
- Render requires `plan: free`, `paidUsageBlocked: true`, `paidPreviews: false`,
  `paidAutoDeploy: false`; Neon requires `plan: free`, `paidUsageBlocked: true`;
- an unused Cloudflare timer is exactly `{status: not-used}`; otherwise require
  verified private evidence, `plan: free` and `paidUsageBlocked: true`.

These are preconditions, not claims that the actual accounts satisfy them. Never
fabricate a proof/digest to make a missing control pass. Runtime/model/runner drift
requires renewed private verification and a matching execution-policy digest.
An optional API-equivalent estimate never authorizes any positive incremental
spend. Rejected configuration reports only `HOLD_COST_CONFIGURATION` or
`PAID_PATH_FORBIDDEN`, never raw private JSON, credentials or billing observations.

For the initial inspected runtime the execution-policy digest is
`821f0b981bfd2bca916ff5c4f49ee6c8b7d4a1fef017309263072f16fae81ce6`.
This is a public code-configuration digest, not private account evidence or approval.
The late guard also checks the actually prepared model arguments. Provider/endpoint
overrides, duplicate/unapproved models and `--bare` are refused.

### Review corrections and held credential binding

Private Claude evidence additionally requires `usageCredits: false`,
`creditPurchases: false` and `credentialFingerprint`: SHA-256 of the exact installed
OAuth credential whose account controls were verified privately. Missing/unknown
credit controls hold; enabled credit use/purchase is refused. Never place the
credential or its private fingerprint proof in public documentation or prompts.

The actual model-launching runtime must compare its own credential to that proof
before contacting the provider. The existing action receives OAuth only inside its
reserved model step, so its earlier credential-free boundary cannot establish this
binding. **That action route deliberately remains held.** Do not remove this hold
or move OAuth into a preparer to get a green run. P03's trusted runtime must perform
the same-credential comparison inside the reserved invocation and pass capability
checks before activation. Function-level fixture coverage is not live proof.

All nonempty model override variables and exporter/telemetry configurations outside
the included policy are refused. Argument validation tokenizes a strict subset of
the pinned action's quoting rules, rejects unknown/duplicate/fallback model forms
and requires `--restricted`. Actual code, review, drill, discovery and planner
argument builders are covered. No shell or variable expansion is performed.

Trusted factory CI dispatch and dependency-artifact jobs now call
`validate_zero_cost` before those side effects. The private policy is passed to
that trusted metadata step, with no OAuth or App credential. Native PR/push CI
resource reservation remains P05; this does not claim that P05 has shipped.
