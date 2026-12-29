# Unconfirmed #471 coding handoff

[Incident #474](https://github.com/haideearus/cypress-realworld-app/issues/474)
concerns one request from [the sender](https://github.com/haideearus/cypress-realworld-app/actions/runs/52596271636/job/162750310908)
on 29 December 2026. A missing child does not prove that the request was never sent.
The existing worker must reject any late job without an exact live grant and run binding.

## Scope

This command is a local maintenance tool. It makes no workflow, approval,
merge, dispatch or production requests. No workflow runs this command.
Only the owner can use it after a separate review of this exact operator
revision by the Bootstrap Review App. The recovery proposal stays in draft.
Any future change to the installed worker still requires protected CI,
independent review, approval to release, and qualification.

The only eligible ledger is one owner stop commit directly above
`b372d139850534434d276ec2c0f0a957c4475f54`. Only the stop bit may differ.
The only eligible main commit is `79b8456470d242d5efad25e587dc1dc322c49bdb`.
Follow ordinary reconciliation if GitHub surfaces the original job. If anything
else changes, stop and investigate. Do not retry the dispatch or edit the ledger by hand.

## Checks and execution

1. Reproduce the transition offline in the clean reviewed checkout using Node
   22.20.0. The frozen ledger commit must be in the local Git object database.
   `node scripts/maintenance/rehearse-471.cjs` uses an in-memory Git fixture.
   Run `node --test scripts/tests/factory-incident-471.test.cjs` as well.
2. Pause automatic, ordinary and merge pickup, retain the one-ticket cap,
   both required checks and the human production gate. Run the existing
   Stop preview on protected main, then Stop. Require a durable stop and no
   outstanding runs, cancellation errors or ambiguous merges. The original
   pending dispatch and completion will still prevent normal resume.
3. In the exact reviewed checkout, supply the operator PR number, independent
   check ID, and full stopped state commit to
   `node scripts/maintenance/quarantine-471.cjs --preview PR CHECK STOP_REF`.
   Confirm this action covers #471 only. Supply those same values and the
   returned digest to
   `node scripts/maintenance/quarantine-471.cjs --execute PR CHECK STOP_REF DIGEST`
   once. The command authenticates the owner and rechecks the evidence before
   a single fast-forward update. A missing acknowledgement requires a fresh
   read of the ref, receipt and lifecycle. Never assume a write failed.
4. Verify exactly three changed files. The state index points to the held
   lifecycle and an incident receipt containing the full original intent and
   companion. The funding and token ledgers must compare equal. Both grants
   remain reserved and cannot fund any other attempt. The only released
   resource is the queue slot. No replacement coding request is permitted.
5. From the unchanged protected release, verify the state and preview resume.
   Resume only after the receipt checks and zero-cost controls pass. Restore
   the three previous pickup settings. Confirm #471 stays held with no eligible
   coding allowance, even if a delayed job appears. Keep the issue open.

The maintenance record does not count towards consecutive automatic merges.
The next ordinary ticket needs its own full chain of coding, CI, independent
review and protected merge. Render approval remains manual.
