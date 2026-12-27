# Evidence for regular coding and review on #418

The supervised exercise fixed a defect through [#425](https://github.com/haideearus/cypress-realworld-app/pull/425).
The factory charged 368,699 of 1,500,000 budget units across the ticket, including interrupted attempts.
The [coding run](https://github.com/haideearus/cypress-realworld-app/actions/runs/52052472416)
and [independent review](https://github.com/haideearus/cypress-realworld-app/actions/runs/52057648805)
have separate receipts. [Release CI](https://github.com/haideearus/cypress-realworld-app/actions/runs/52060065709)
passed for `8d135d1784cf091eb014744708ac61eaf72e6129`. The
[settled ledger](https://github.com/haideearus/cypress-realworld-app/commit/2e66932db8c2db643de5b6cd2878ead5daeb597c)
retains the original attempts. The operating policy still requires a person to approve production.

## Why installation has two reviews

The registry normally permits one append on top of the exact release that generated the evidence.
An old handoff test incorrectly assumed that the installed registry would always lack both roles.
Installing the real record would make this test fail. Changing the test first would move the release.

1. With pickup paused, independently review a temporary installer and the corrected test. Keep the
   registry unchanged. Recompute the record from the protected release while that release is still
   current. Hold if either role can run with the temporary controller or if a receipt is missing.
2. After both required checks, a protected merge and successful release CI for the installer,
   independently review the exact final tree on `codex/v3-417-install-qualified-roles`. The second
   change restores every temporary file to its byte-for-byte #425 version and appends the measured
   record. Its parent verifies the proposed tree. Only this installation accepts the review App in
   the owner maintenance path. The identity is the App ID 6022589 and the review ID is its check run.
   The signed-in owner does not count as an independent reviewer. Both checks and the runner budget
   still apply. The completed installation contains no installer or additional approval path.

The only differences from the measured release after installation should be this document, the
handoff regression test and the registry append. Keep the factory paused on any mismatch. Run
`node scripts/factory/model-runtime.cjs capability` from the exact clean Linux checkout to check
both roles without inference. Verify release CI again before approving the deployment.
The approved runtime is `factory-supervisor-sdk@0.3.322`. Its version 2 record digest is
`f76f0903d58f1966605a97bc3784cb8ea8b9863b576630d183330a6077f1d226`.
The measurement covers this controller and SDK lock only. It does not qualify arbitrary changes,
prove helper coverage, start a worker or demonstrate pickup of the next ticket.
