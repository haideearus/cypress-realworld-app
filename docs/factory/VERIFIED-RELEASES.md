# Completing V3 application issues

A protected merge releases the worker for another repair. A merged application
issue stays open while the production release awaits the owner. The V3 ticket
and its accounting history are immutable evidence. GitHub's completed issue is
the receipt for the separate closure operation.

## Manual Render releases

1. Confirm the full SHA and successful **Factory CI** push run on main. Keep
   deployment on hold and use **Manual Deploy → Deploy a specific commit**
   on the Render service. Only the owner approves production.
2. Open [Verify manual Render release](https://github.com/haideearus/cypress-realworld-app/actions/workflows/factory-render-receipt.yml)
   on main and enter the green push run ID and full release SHA. The operator
   can prepare this job before deployment. The owner approves **production**
   for the exact commit after the dashboard reports it live. Never approve a
   different SHA. If main changed before confirmation, use a newly tested
   release. This job only reads GitHub and the public app. It has no deploy
   hook, model credential or issue write permission.
3. [Close verified app repairs](https://github.com/haideearus/cypress-realworld-app/actions/workflows/factory-ticket-closure.yml)
   checks the release automatically on successful completion when pickup is on.
   A scheduled check at 04:25 and 16:25 UTC can catch up after a missed event
   or pause. GitHub controls actual start times. A manual run of this closure
   workflow only previews one issue. Use the confirmed receipt's run ID or a
   successful **Approved production deployment** run ID. A screenshot or a
   passing health endpoint alone cannot authorize closure.

## What the closer checks

The same ledger reader validates old schemas or the current V3 index. Each
open owner-authored application ticket must retain its factory-ready label,
source, admission, criteria, unique protected squash and independent review.
The job replays its saved CI, gate, review and landing evidence against GitHub.
It requires a settled ticket and release budget. Reserved qualification cases,
dependencies, held or edited issues and other non-ordinary work are outside
this operation. Legacy feature parents keep their existing separate checks.

The approved build must be live, healthy and ready with a working frontend.
A later release on main is acceptable only if it still contains the repair and
the comparison is complete with no changed or renamed repair paths. The
release CI runs the regression suite. Live checks deliberately avoid creating
payments or accounts in production. A later edit to an overlapping file
requires new evidence even if it is harmless.

The job considers up to twelve candidates and completes at most five per run.
Before changing one issue it rechecks the approved build, live status, issue
and the immutable ticket evidence, including the original pickup receipt and
the stop flag. Unfinished work on the issue or its release holds closure. A lost response
causes one confirmation read. There is no blind write retry. A later wake
will consider only open issues. This flow never writes the ledger, spends
model credits or grants a new attempt.

## Protected upgrade

Use the exact base of the release reader and the two checks bound to its
reviewed tree. The subsequent #494 update requires this reader's tested
squash on main and the same thirteen file versions reviewed for #492.
The separate #501 update needs its own protected admission and a fresh
worker measurement. Keep #503 unlabeled and ordinary pickup paused until
its isolated qualification profile is installed.
Do not reset #500's accounting or deploy an intermediate build.

## Qualifying the accounting upgrade

The setup PR for #383 preserves complete token and cost data before any
summary conversion. A missing or inconsistent usage record remains held.
Earlier grants and the charge on #500 cannot be replaced by this change.

Use one supervised Claude Pro case, #503. Its acceptance criteria, test file,
application file and original source blob are fixed. The setup on main runs
the SDK measurement without inference. The first registry-only PR appends
one permit for that measurement after both checks. The case submits a
regression, resumes from that checkpoint within its original budget and
runs an independent review. It does not qualify as unattended pickup.

Only a protected merge, settled usage, successful main CI and verified
interruption and checkpoint evidence can qualify a second registry-only PR
for normal coding and review. All earlier records remain in order. Leave
automatic pickup paused until the qualified worker is installed. Deploy only
the final tested release with the owner's manual approval.
