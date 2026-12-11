# Team credit rollout

1. Apply `20261207120000_team_credit_usage.sql`. This creates `social_credit_policy`,
   `team_social_credit_usage_periods`, and `team_social_credit_allocations`.
   Leave both enforcement flags unset initially. Legacy general usage, Stripe
   metering, and legacy upgrade automation continue in shadow mode. Keep the
   existing Stripe `social_post_limit` metadata: the deployed legacy counter
   still uses it. Dashboard pricing and checkout use the legacy tier amounts
   until the Dashboard's general credit policy flag is enabled.
2. On Stripe **products**, set `limit_code` and optional `limit_version_key`
   (default `v1`) to select an exact `social_credit_policy(code, version)` pair.
   `v1` preserves current general allowances without X caps. `v2` adds X caps
   for the same products; Legacy remains unlimited. Upgrade paths stay within
   each version. Missing or unrecognized pairs are not unlimited. Run
   `bun run ops/check-stripe-limit-codes.ts` from `dashboard/` to audit the
   configured products. Webhooks read the current Stripe subscription named in
   the event and sync its period without resetting counters. A cancellation
   closes only the period tied to that subscription. Backfill and on-demand
   sync still resolve the subscription by customer;
   posting workers can also initialize a missing period from Stripe. Reconcile
   periods after changing product metadata, or to repair a missed webhook:
   run `bun run ops/reconcile-team-social-credit-usage-periods.ts <team_id>`
   from `dashboard/`.
3. Run Trigger's `backfill-team-credit-usage` with `{}` to preview. Use
   `{"team_id":"…"}` for one team and `{"dry_run":false}` to write. Keep the
   same options when resuming with the returned checkpoint. The task does not
   write Stripe meter events. Use `accept_caption_reconstruction: true` only if
   reconstructing X text from current captions and premium settings is acceptable.
   Review unresolved entries before enabling enforcement: backfill is not a gate.
4. Set `QUICKSTART_X_ENFORCEMENT_ENABLED=true` on Trigger and Dashboard when
   ready. Quickstart X caps use recorded successes and reservations, even if
   history is incomplete. X caps never trigger upgrades.
5. For general publication admission, set
   `SOCIAL_CREDIT_POLICY_ENFORCEMENT_ENABLED=true` on Trigger. A finite policy
   without an upgrade target caps new publications; a finite policy with a
   target allows overage. Set the same flag on Dashboard when ready to use
   catalog allowances for pricing and checkout.
6. The legacy `process-usage-limits` task continues sending warnings and
   managing upgrades on its five-minute production schedule. The new
   `process-social-credit-usage-limits` task has no schedule. A manual run can
   send real 80/90/95% warnings and modify Stripe renewal schedules. Disable
   the legacy schedule before running the new task against the same teams.
   The new task uses consumed ledger credits and keeps the existing warning
   deduplication and retry behavior. If usage outgrows a scheduled tier, it
   follows the policy chain to the first tier that covers usage or the highest
   reachable tier.
   Null limits are unlimited. Upgrade targets use `default_stripe_product_id` from the
   selected policy and require matching metadata and compatible recurring default
   prices. Coordinate metadata version changes across the upgrade path. If
   Enterprise 300K is configured, populate its product ID in both policy rows.
   Existing
   `USAGE_UPGRADE_EXEMPTIONS` still apply to upgrade automation.

Allocations start `reserved` at publication time, move to `consumed` on a
successful result, and move to `released` on any failed result, including X
timeouts. A later attempt of the same Trigger run (including an OOM retry)
releases its old hold and checks quota again before reserving. A consumed
allocation replays the success without publishing or metering again. A
different run cannot replace an outstanding hold. If a provider accepted the
first request before the worker recorded success, retrying can still duplicate
the publication. Backfill can reconcile saved successes. Verify that no
publication occurred before manually releasing a hold. `post_result_id` is
retained even if the result is deleted.
