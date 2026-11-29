# Lifecycle v3 cutover and rollback gates

**Stage 0 status: not authorized for activation.** Implementation is authorized;
production approval, destructive data operations and additional spending are not.
Additional spending remains forbidden at USD 0. This runbook performs no action.
Use the dated [baseline](BASELINE-2026-11-29.md), then refresh all refs and attempts.

## Gates before any live switch

1. Verify [zero-extra-cost controls](ZERO-EXTRA-COST.md); resolve every required
   unknown with dated private evidence and sanitized status. Current result:
   `HOLD_COST_CONFIGURATION`.
2. Complete independent review, native exact-head CI and protected PR integration
   for the compatible reader/writer code. Current result: disabled v3 modules implemented locally; native CI/integration pending.
3. Prove runtime usage attribution, maximum reserved in-flight bound, interruption,
   portable checkpoint and trustworthy provider reset/capacity signal. Current result:
   unproven; no speculative model probe or allowance reset.
4. Select concrete measured resource profiles and digest; prove native CI advance
   reservations, shared release accounting and all-lane parity. Current result:
   no selected profile; old count limits remain installed.
5. Rehearse atomic parent-tree-preserving migration, legacy usage/unknown allocation
   import, archive recovery, old-reader v3 refusal and active-agent stop.
6. Inventory active/queued workers **and separately every legacy deployment**.
   Resolve terminal state/side effects and record fresh proof before migration.

## Legacy operations that need individual reconciliation

| Observed operation                                                                                                                                         | Evidence and next required proof                                                                                                                                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [46265466437](https://github.com/haideearus/cypress-realworld-app/actions/runs/46265466437), waiting obsolete deploy for `e0660a3...`                      | Named human gate visible. If still unstarted and obsolete, use supported cancellation only after current-main/side-effect checks; require API terminal confirmation. Never approve it to clear the queue.      |
| [46281738774](https://github.com/haideearus/cypress-realworld-app/actions/runs/46281738774), pending deploy for `a53f68c36750e77add579e62426e7bf87d55a4d7` | Recheck candidate at execution; queue status/empty approval list is not terminal evidence. Do not cancel a started or ambiguous hook; reconcile exact Render/live receipt.                                     |
| [43467058965](https://github.com/haideearus/cypress-realworld-app/actions/runs/43467058965), retained queued automatic run                                 | Apply the full existing quarantine identity, containment and empty job/check/artifact/deployment proofs fresh; do not treat zero jobs alone as a permanent exemption. Preserve its history and reader refusal. |
| [43527828320](https://github.com/haideearus/cypress-realworld-app/actions/runs/43527828320), queued historical status workflow                             | Reconcile separately; no active repair reservation was observed.                                                                                                                                               |
| #333 / PR #336                                                                                                                                             | Preserve accepted root, prior review/CI and consumed grants. Current PR head differed from reviewed head; do not count stale proof as complete.                                                                |
| November weekly planner                                                                                                                                    | Preserve failed grant and week identity. Import trustworthy partial resource usage, retain unknown allocations; reconcile or hold rather than issue a fresh envelope.                                          |

The current deployer does not read the usage ledger and stores hook evidence as
runner/artifact receipts, not a central v3 intent. An old waiting approval can
survive a schema change. Audit historical deployment artifacts/live release before
claiming all hook outcomes reconciled; that reconciliation is not complete at Stage 0.

## Ordered execution after all gates pass

1. Record exact main/control refs, effective profile/configuration digests, native
   checks and protection settings. Revalidate immediately before mutation.
2. Invoke the existing supported owner stop; record actual stop result and all
   nonterminal attempts. This runbook does not invoke it now.
3. Settle/reconcile legacy parents, reserved grants, merge effects and waiting or
   in-flight deploy/hook attempts. Cancellation request is not terminal proof.
4. Migrate from an expected pinned ref using compatible code, same-commit root and
   record writes, retained parent tree and non-force CAS. Verify hashes/totals;
   prove old readers reject v3. Preserve unknown historical consumption explicitly.
5. Select the verified resource policy, enable one processing slot and activate all
   lanes together. Remove live 20/day/coding/review/retry/session business gates and
   five-cycle loop only when their resource-controlled replacements are proven.
6. Resume through the supported owner mechanism on preserved balances; observe
   12-24 hours PC-off with events/timer/health, queue handoff and typed waits.
7. Obtain named approval for an exact current eligible production candidate, then
   verify the exact live release and each covered root's behavioral witness.

## Rollback boundaries

- Before migration: disable new behavior and retain old-mode evidence/gates.
- After v3 state exists: durable-stop and forward-fix with compatible code. Never
  downgrade schema, drop usage/unknown reservations or restore a legacy writer.
- Ambiguous external effect: reconcile by identity before retrying. Do not assume
  a cancellation prevented a deployment hook or merge.
- App observations/workboard: disable independently; do not drop production data.
- Any free-service/provider exhaustion: retain state and display the hold. Do not
  buy capacity, recharge, upgrade, switch paid provider or silently reset a root.

## Course and human evidence

The user-supplied course documents require the maintenance loop, least privilege,
protected branch, named production gate, pinned dependencies, secret handling and
audit; M2 adds cost cap and the one-minute active-agent stop. M1 is due
1 December 2026 at 23:59 campus time, with up-to-ten-minute narrated video and one
A4 PDF; confirm the campus timezone. The full v3 rollout is not promised before M1.
Keep the existing evidence index and human-action history; setup/approval actions
are recorded honestly and fixtures are never represented as live production fixes.

## P02 disabled implementation and fixture rehearsal

The new `LifecycleStore` dual-reads validated v1/v2 and v3. Its writers default to
`LIFECYCLE_WRITES_DISABLED`; no workflow imports it yet. Legacy `Ledger`, policy
and active-ticket readers intentionally reject v3. Never activate a legacy writer
against migrated state. Compatible workflow routing is a later cutover gate.

Each admitted root uses a deterministic source hash. The original accepted
criteria hash stays immutable; title/body changes append an amendment receipt.
An explicitly linked report with the same accepted criteria binds to the existing
root. Conflicting scope requires reconciliation, not a replacement allowance.
Consumption never decreases and ordinary mutation cannot increase the policy
or approved envelope. Resource policy selection/adjustments belong to P04.

`mutateLifecycle({expectedRef,id,mutationId}, fn)` receives cloned `{state,lifecycle}`.
The callback must be a pure local transformation; it returns `{lifecycle}` plus
optional `activeTickets` or `stopped`. It cannot edit indices or another worker's
ownership. CAS conflict reloads and reports `REF_CONFLICT`; the controller must
re-evaluate at the new ref. No external side effect belongs inside a callback.
Replaying an already committed mutation returns its hash-verified original
receipt without invoking the callback, even if the acknowledgement was lost.
That old receipt is evidence, not the current spendable balance; controllers must
read the current root before allocating another stage. Admission replays bind to
identical source/criteria/envelope/link intent. Stage-specific mutation IDs must
encode the exact accepted operation; P04/P06 will bind grant and stage identity.

`migrateV3({store,expectedRef,inventory,legacyUsage,dryRun})` defaults to preview.
Its inventory and usage must come from a pinned trusted control-plane collector,
never from issue/model/candidate content. The complete inventory attests the exact
source ref, main SHA, stopped admissions, every worker and deployment, terminal
attempts and reconciled/no-start hook outcomes with evidence digests. The new
function validates these receipts and cross-checks every active/reserved legacy
parent, but does not itself collect or authenticate external provider evidence.
Live collection, freshness, historical hook reconciliation and deployment races
remain P14/P17 activation gates. An unresolved merge intent also blocks migration.

The migration writes root index, lifecycle records and report in one commit on
the parent tree, then advances `factory/state` without force. The old commit stays
reachable and pins the original ledger/digest; raw legacy payloads are not copied
into new public receipts. All imported tickets and weekly planning actions retain
historical known usage and unknown allocations. Missing token data is explicitly
`LEGACY_USAGE_UNKNOWN`, including when recorded numeric fields are zero; it is
never a zero-cost/unused allowance. No imported root receives fresh headroom.
The durable stop stays set and no processing slot is imported. Historical discovery
sweeps use their validated head, charter and day as the canonical `discover:`
source; synthetic legacy ticket numbers never become an alternative action root.
Unknown imported allocation cannot decrease through an ordinary mutation; its
settlement requires a later evidence-bearing reconciliation contract. A successful
migration replay must match its original inventory and usage hashes.

Local fixture evidence covers retained files, atomic roots/receipts, competing
workers, replay after lost acknowledgement, edits/linked reports, old-reader
refusal, terminal-deployment gates, preserved usage, preview without writes and
interruption before the ref update. It does not certify a live migration.

The durable stop can coexist with the current running owner. Record it before
requesting cancellation and retain that ownership until terminal evidence permits
release. A stopped ledger refuses acquisition or replacement. A running owner
cannot change its run, attempt or grant in place, including on the same root.
P06 must establish terminality before committing the explicit release.
