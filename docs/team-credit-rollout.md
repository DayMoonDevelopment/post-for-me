# Team credits: shadow rollout

`team_credit_usage` and `credit_allocations` are additive. The dashboard, legacy
post counter, X admission, and billing automation continue to use the legacy
usage windows. The new path does not block any publishing, including for teams
with `upgradable = false`. Stripe metering is still emitted by the legacy path only.

1. Apply `api/supabase/migrations/20261207120000_team_credit_usage.sql` before
   deploying code that calls the new RPCs. Existing `limits.*post_limit` columns
   remain writable: the new credit names are generated from those values so
   pricing, API-key metadata, analytics, and legacy caps cannot diverge.
2. Deploy the API and dashboard Stripe webhooks. Both subscription webhook
   endpoints reconcile from current Stripe state. The API remains responsible for
   its Stripe mirror and never writes Unkey. Dashboard key access still comes
   from Stripe subscription status and the existing credential rules; credit
   sync and key access each run even if the other fails.
3. From `dashboard/`, run `bun run ops/reconcile-team-entitlements.ts` in the
   intended environment to initialize existing teams. Pass a team ID to repair
   one team. This does not modify Stripe subscriptions, Unkey, or legacy usage.
4. Deploy the API dispatcher before the new Trigger posting worker, and drain
   or re-dispatch any older `process-post` jobs that lack project context. Set
   `TEAM_CREDIT_SHADOW_ENABLED=true` on Trigger to record allocations in
   parallel. Unset it to stop shadow recording without changing legacy limits.
5. Compare the same billing periods in both paths. New-period rows start at
   zero: current-period history before the shadow start and unresolved legacy X
   holds are **not** imported by this release. Inspect reservation/transition
   errors and unresolved allocations; non-X provider failures that cannot be
   classified safely remain ambiguous rather than being counted as successes.
   Reconcile history and holds before switching dashboard usage or X enforcement.
   The enforcement cutover and legacy retirement are separate changes.

`team_entitlements.upgradable` is manually managed and defaults to `true`.
Neither webhook changes it. The usage job skips opted-out teams and checks for
pending schedules tagged `usage_based_upgrade` on its next tick. When opting a
team out just before renewal, verify the pending Stripe schedule has been
released before its effective time; do not cancel a manual schedule.
