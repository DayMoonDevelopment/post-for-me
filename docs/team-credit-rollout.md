# Team credit rollout

1. Apply `20261207120000_team_credit_usage.sql`. It is the only new migration;
   do not apply the superseded, unpublished branch migrations. The deployed
   general counter and Stripe metering remain unchanged. On Stripe products,
   configure `limit_code` to match `limits.code` (including `legacy` where
   appropriate). The credit catalog does not determine subscription or key access.
2. Deploy the API dispatcher before the posting workers. Drain or re-dispatch old
   jobs that lack project context. Leave `QUICKSTART_X_ENFORCEMENT_ENABLED` unset
   initially: the workers record credits without applying quota caps. Definitive X
   failures release reservations; uncertain submissions retain their holds to
   avoid duplicate sends and, under enforcement, overbooking.
3. Run the Trigger task `backfill-team-credit-usage` with `{}` for a dry run.
   Use `{"team_id":"…"}` to inspect one team. When satisfied, run with
   `{"dry_run":false}` to sync current entitlements, import history, and verify
   completed windows. Keep the run options when passing the returned `resume`
   or `team_after` into the next run. If a billing window changes or a team
   reports errors, restart that team's scan after investigating; reruns dedupe
   by account and provider publication ID. The task does not write to Stripe.
4. Review every report before enabling enforcement. Saved X request text is
   preferred. Only pass `accept_caption_reconstruction: true` if you accept
   reconstructing missing text from current captions, overrides and premium
   status. Results may predate the ledger, historical project mode may differ,
   and deleted source records cannot be recovered. An incomplete import does
   not verify a window. Successful results can resolve uncertain X holds;
   release other holds only after confirming the provider did not publish.
5. Set `QUICKSTART_X_ENFORCEMENT_ENABLED=true` **on Trigger** only when ready.
   New capped periods also start unverified: plan to backfill at renewal before
   allowing capped X publishes in the new window. Missing or unverified quota
   blocks only the affected Quickstart X destination. Turning the flag off
   stops cap checks without stopping credit recording. General credits never
   block publication.

`team_entitlements.upgradable` is manually managed and defaults to `true`.
Neither Stripe webhook changes it. The usage job skips new usage-based upgrades
for opted-out teams and cleans up schedules tagged `usage_based_upgrade` on its
next tick. Verify pending schedule removal when opting out close to renewal.
