# Team credit rollout

1. Apply `20261207120000_team_credit_usage.sql`. This creates `social_credit_policy`,
   `team_social_credit_usage_periods`, and `team_social_credit_allocations`.
   Leave both enforcement flags unset initially. Legacy general usage, Stripe
   metering, and legacy upgrade automation continue unchanged in shadow mode.
2. On Stripe **products**, set `limit_code` and optional `limit_version_key`
   (default `v1`) to select an exact `social_credit_policy(code, version)` pair.
   `v1` preserves current general allowances without X caps. `v2` adds X caps
   for the same products; Legacy remains unlimited. Upgrade paths stay within
   each version. Missing or unrecognized pairs are not unlimited. Run
   `bun run ops/check-stripe-limit-codes.ts` from `dashboard/` to audit the
   configured products. Webhooks sync periods without resetting their counters;
    posting workers can also initialize a missing period from Stripe. To repair
    a missed webhook for one team, run
    `bun run ops/reconcile-team-social-credit-usage-periods.ts <team_id>` from
    `dashboard/`.
3. Run Trigger's `backfill-team-credit-usage` with `{}` to preview. Use
   `{"team_id":"…"}` for one team and `{"dry_run":false}` to write. Keep the
   same options when resuming with the returned checkpoint. The task does not
   write Stripe meter events. Use `accept_caption_reconstruction: true` only if
   reconstructing X text from current captions and premium settings is acceptable.
   Review unresolved entries before enabling enforcement: backfill is not a gate.
4. Set `QUICKSTART_X_ENFORCEMENT_ENABLED=true` on Trigger and Dashboard when
   ready. Quickstart X caps use recorded successes and reservations, even if
   history is incomplete. X caps never trigger upgrades.
5. For general credit cutover, set `SOCIAL_CREDIT_POLICY_ENFORCEMENT_ENABLED=true`
   on Trigger. A finite policy without an upgrade target caps new publications;
   a finite policy with a target allows overage and schedules an upgrade for
   renewal. If usage outgrows a scheduled tier, the scheduler follows the policy
   chain to the first tier that covers usage or the highest reachable tier.
   Null limits are unlimited. Upgrade targets use `default_stripe_product_id` from the
   selected policy and require matching metadata and compatible recurring default
   prices. Coordinate metadata version changes across the upgrade path. If
   Enterprise 300K is configured, populate its product ID in both policy rows.
   Existing
   `USAGE_UPGRADE_EXEMPTIONS` still apply to upgrade automation.

Allocations move from `reserved` to `consumed` on success or `released` on a
confirmed failure. Uncertain provider submissions stay reserved. Backfill can
reconcile saved successes. Verify that no publication occurred before manually
releasing a hold. `post_result_id` is retained even if the result is deleted.
