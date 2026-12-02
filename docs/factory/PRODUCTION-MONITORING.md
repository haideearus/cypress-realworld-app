# Production monitoring and maintenance tickets

Implementation ticket: [#33](https://github.com/haideearus/cypress-realworld-app/issues/33).
Snapshot, 16 November 2026: production monitoring, synthetic API journeys and
feed-contract checking are installed and enabled. All three agent switches are
false with a durable stop. Issue #68's monitor-to-repair and verified incident
retirement have demonstrated runs. See [current operations](OPERATIONS.md) and
the [acceptance index](ACCEPTANCE-2026-11-16.md). The initial-off setup steps below
are dated installation history, not instructions to disable installed monitoring.

## What runs in the cloud

The basic availability component checks `/healthz`, `/readyz` and frontend HTML on the
fixed production URL every 30 minutes. Three bounded rounds, separated by
30-second pauses, allow a sleeping free service to wake. It never logs in, writes
production data, seeds a database or calls an AI model. These are availability
checks, not a full browser test of every payment flow. The separate
[synthetic-user API extension](APP-CHECKS.md), installed under #46, adds login,
session, bounded feed and logout checks with a dedicated account. That enabled
journey performs its own synthetic session requests; the no-login description
above applies to basic availability probes. Its rollout does not enable AI agents.

The monitor accepts a healthy deployed SHA even when main is newer: a newer
commit may still be awaiting human deployment approval. A green Actions run
means the observation succeeded; read its summary to see whether the app was
healthy. A reported outage can produce a green monitor run.

After a persistent failure it creates one `factory-ready` diagnostic issue with
fixed acceptance criteria. No response body, headers, credentials or external
instructions are copied into the ticket. The diagnostic must stop if it finds a
hosting quota, credentials or provider problem instead of a reproducible code bug.
It must not upgrade a service, change credentials or invent a patch.

Repeated failures keep the same incident. The monitor cannot give an exhausted
ticket a fresh daily budget. There is at most one active incident, two publication
intents per UTC date, and 180 retained incident records before owner maintenance.
The separate AI admission allowance uses **Europe/Bucharest** and is not consumed
by monitoring or by creating an issue.

## Why a monitor ticket can enter the factory

The issue must match a durable receipt in `factory/monitor:monitor.json`: issue
number, criteria hash, incident ID, workflow commit, source run and first attempt.
The source must be a successful main `Production monitor` run with its actual
publication step successful. A label or `github-actions[bot]` author alone does
not qualify. Edited criteria, forged receipts and failed runs are rejected.

Pickup and admission check the active receipt. The admission ledger keeps its
immutable proof; merge verifies it again, allowing a later healthy observation
without changing the approved task. Owner-created `factory-ready` issues retain
their existing behavior. Historical issues without eligibility remain untouched.

The monitor uses its own GitHub Actions token to write issues and the monitor
registry. It has no Claude secret, App private key, deploy hook or paid API key.
The GitHub App keeps its existing permissions, including Issues **read**. The
automatic preview gains Actions **read** to verify a monitor's source run.

## Original setup after review and merge (completed installation)

1. Keep `FACTORY_ENABLED`, `FACTORY_AUTOMATION_ENABLED` and
   `FACTORY_AUTOMERGE_ENABLED` set to `false`.
2. Under **Settings → Secrets and variables → Actions → Variables**, add
   `FACTORY_MONITOR_ENABLED=false`. No new secret or provider account is needed.
3. The daily ceiling of `20` is now installed and observed. Preserve it during
   documentation work. If today's budget is exhausted, use the next Bucharest
   daily window; do not reset history, reuse another review ticket or bypass review.
4. Open **Actions → Production monitor → Run workflow**. Select **main** and
   leave the preview checkbox checked. Click **Run workflow** once.
5. Open its summary. Expect `outcome: preview`, `healthy: true`, three `ok`
   checks and no new issue or registry write. All factory switches stay false.
6. In a separately authorized controlled trial, set only
   `FACTORY_MONITOR_ENABLED=true`, run with preview unchecked, and inspect the
   summary. A healthy run creates no ticket. Do not break production to test it.
   Restore the monitor switch to false afterward if the trial is complete.
7. Separately enable ongoing monitoring when ready. Turning the monitor on does
   not turn coding, pickup or merging on. Automatic repairs need the existing
   factory switches and limits; production deployment still requires the named
   owner's approval. Keep Claude usage credits/extra usage off.

No real failure was injected during the original implementation. Local fixtures
covered deduplication/provenance; subsequent cloud preview and the full incident
trial for issue #68 are recorded in the acceptance index. Extended scheduled overnight
operation remains separate acceptance; see the dated index for that distinction.

## Limits, costs and operator recovery

For a controlled cloud demonstration without breaking Render, use the separately
reviewed [monitor repair rehearsal](MONITOR-REPAIR-REHEARSAL.md). Its temporary
fixture, ticket origin and registry are isolated; drill recovery never supplies
production admission or approval evidence. A live rehearsal must be demonstrated
before claiming it passed.

The higher daily ceiling permits 20 **new tickets**, not 20 model calls. Existing
ceilings remain: five coding sessions, four automatic retries, 200 turns per
session, 30 minutes and one simultaneous ticket. The ten-review ceiling from
PR #40 is now installed and observed; consumed reviews are retained and lower
configured limits still apply. A larger
allowance can consume included Claude Pro usage sooner. It adds no API-key
fallback or purchased capacity and cannot enforce provider billing settings.

Monitoring uses standard GitHub runners and ordinary public HTTP requests. Free
hosting/database usage still counts toward the providers' quotas. A 30-minute
probe can wake a sleeping service. GitHub schedules are best effort and public
repository schedules can stop after inactivity; this is not an uptime guarantee.
See [GitHub scheduling rules](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)
and [Render Free behavior](https://render.com/docs/free).

An issue-create intent is written before a single POST. A timeout, cancellation
or failure afterward can leave `publication_needs_owner_recovery`: inspect the
real issue and source run before repairing state in an owner-reviewed operation.
The monitor deliberately does not retry an uncertain publication or trust a
receipt from a failed source run. Do not delete the registry or reset counters.

A healthy observation alone does not prove a deployed repair. The
[#63 acceptance setup](MONITOR-TO-REPAIR-ACCEPTANCE.md) adds verified automatic
retirement after genuine review/merge, named-approved exact-release deployment
and fresh matching probes. It persists close intent and confirms the exact issue
is completed before clearing the active pointer; usage and original criteria stay
intact. Missing proof yields `recovery_held`. Manual closure alone cannot rearm the
production registry. Generic stale-run recovery remains separate.

To stop new monitoring work, save `FACTORY_MONITOR_ENABLED=false`; also cancel an
active monitor run if needed because GitHub can snapshot variables. To stop agent
work, use the supported owner `node scripts/factory/stop.cjs --execute` command
and verify its result and all three false variables. Setting variables alone is
not the demonstrated active-stop procedure; see [operations](OPERATIONS.md).
Previously admitted ticket history and outstanding incident evidence remain.

## Automatically captured app errors

The P11 capture route accepts signed-in, same-origin browser hints. The
server also observes unexpected API 5xx responses on supported app screens.
The PostgreSQL record has a fixed category and screen, the server-stamped
release and observation times, and a count. Server confirmation is recorded
separately from browser hints. The collector reads one exact receipt, with
no acknowledgment write.

Capture is disabled by default. Configuration on the protected server needs
a valid deployed SHA, `FACTORY_OBSERVATION_CAPTURE_ENABLED=true`, an explicitly
verified `FACTORY_OBSERVATION_STORAGE_BYTES` allocation, and
`FACTORY_OBSERVATION_RETENTION_DAYS`. A separate server-only
`FACTORY_OBSERVATION_READ_SECRET` authorizes receipt and status reads under
`/api/factory/observations`. Keep that secret outside the browser and
model jobs. Capture can be disabled independently while the collector reads
existing receipts.

The write guard measures its two observation relations and reserves pages for
the next write. The status route reports the configured allocation, measured
size, reserved pages, and capture hold or overflow. Retention expires evidence
for verification and resets the sighting count after an idle gap. The compact
identity and publication state stay available for deduplication across
releases. The status route lists the count in each publication state and
the publisher pause deadline when one applies.

### Automatic issue filing

P12's app-side publisher wakes immediately after the first observation
commits. It also recovers due work at service startup or after a scheduled
wait for a pending item. A bounded sweep on ordinary signed-in app activity
recovers rows from the previous Render instance during a deployment. With
no outstanding work or app use, the publisher stays idle. [Render deployment sequence](https://render.com/docs/deploys#zero-downtime-deploys)

The service can publish without taking the factory's repair worker slot.
Repeated sightings retain the original issue number and update the
observation record. Issues show the initial **awaiting automated verification**
status. The protected intake records whether independent evidence has
verified the fault. The repair controller will use that evidence with
its existing queue and runner allowance.

Publication is disabled by default with a separate
`FACTORY_OBSERVATION_PUBLISH_ENABLED` switch. Either capture or publication
can be disabled independently. Disabling publication preserves the outbox
and existing GitHub issues. The publisher uses a dedicated GitHub App
installed on this repository with `Issues: write` and `Metadata: read`.
Configure `FACTORY_OBSERVATION_GITHUB_APP_ID`,
`FACTORY_OBSERVATION_GITHUB_INSTALLATION_ID`,
`FACTORY_OBSERVATION_GITHUB_REPOSITORY_ID`,
`FACTORY_OBSERVATION_GITHUB_BOT_LOGIN` including `[bot]`, and
`FACTORY_OBSERVATION_GITHUB_BOT_ID` in the protected service. Put the key
in a server secret file and configure its absolute path through
`FACTORY_OBSERVATION_GITHUB_KEY_FILE`. The process mints an installation
token scoped to that single repository and those permissions. Receipt
readers use the separate collector secret. [GitHub installation token scope](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app)

The database lease ensures only its owner can arm an issue create. A
confirmed GitHub rate rejection postpones publication across service
instances until the wait passes. A lost or ambiguous response is
reconciled by exact bot identity, repository and immutable issue text,
including issues that have already closed. Keep the v1 issue title and body
stable so a new deployment can still match an earlier request. An
unresolved send stays `uncertain` until reconciliation finds an exact
match. A confirmed rejection appears as `held` and can recover after a
backoff once its permission or configuration is corrected.

Local tests use disposable PostgreSQL and a simulated GitHub boundary.
Capture, publication and verification use zero Claude calls. Enable the
live publisher only through the protected rollout with verified Render and
Neon headroom. The protected rollout includes the 60-second deployed
acceptance test.

### Protected observation intake

The existing **Factory event wake** workflow can accept an issue-open
event from the configured app bot. Its isolated intake job reads the
canonical GitHub issue and the exact Neon receipt from the existing
Render service. The job starts only when
`FACTORY_OBSERVATION_INTAKE_ENABLED` and runner-time mode are configured.
Set the app ID, bot login and ID, and repository ID to the same values
as the publisher. Give the intake job the same collector read secret
configured on Render. Its zero-cost policy and public-repository checks
run before the Render request. The job uses model-free metadata access
and stores sanitized evidence in `factory/app-observations`.

An issue that arrives before the publisher saves its GitHub number is
recorded as pending. The existing scheduled wake can recover a missed
event or revisit pending evidence. For a render error or an unhandled
exception, the metered discovery worker exercises the affected screen
in a disposable app at the deployed revision. The fixed checks cover
the transaction feed, new transaction, transaction detail, settings,
notifications, and bank accounts. The verifier requires the matching
fault in two attempts. Intake reads the latest settled result and its
independent observer receipt. A newer incomplete or conflicting run
holds repair eligibility. Unclassified screens stay awaiting verification.
Browser-reported HTTP errors require a matching server confirmation. A matching server
confirmation requires the current deployed SHA and a release on
protected main's history. A later release can refresh the same issue's
evidence. The runner-time pickup controller reads fresh proof from the
exact issue, collector receipt, live release, and protected main before
reserving or sending work. When evidence changes after a reservation,
the controller releases unused runner time if it can prove the request
was unsent.

The local shared queue gives existing owner repairs and verified
functional discovery repairs their established priority. Eligible app
observations are considered before feature work. The exact fingerprint
and issue admit one repair lifecycle. An active worker keeps its slot
until its authenticated completion settles. Both triage jobs are
model-free, and their measured time counts against the same allowance
used by later stages.

When `FACTORY_EVENT_PICKUP_ENABLED` is enabled, a verified opening from
the configured bot can immediately start its own model-free triage if
the shared slot and queue order allow it. Scheduled pickup and the
check after terminal settlement use the same queue. The local fixture verifies the handoff through
triage. Hosted pickup requires approved worker authority and runner
profiles. Live acceptance uses the existing Render app and its Neon
database after protected rollout. The test measures issue filing within 60
seconds while another repair runs, verifies one issue for repeats, and
checks that the next eligible repair starts after terminal slot release.
Full repair acceptance also requires the installed coding worker and
hosted delivery of the fixed browser evidence.

For the hosted test, sign in on the existing Render URL with a dedicated
test account while a different repair owns the worker slot. Exercise a
controlled, non-destructive failure on a supported screen. Record the
observation time and GitHub issue creation time, then repeat the same
action. Check the single issue number against the collector receipt and
its updated count. Record the previous worker's terminal release and
the next eligible repair's job start. A browser fault used to test repair
pickup must also reproduce in the independent check at the deployed
revision. A browser-only injection can exercise capture and filing while
its issue stays awaiting verification.
