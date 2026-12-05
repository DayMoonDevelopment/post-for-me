# Quickstart X caps: operator checklist

## Metadata and rollout

1. Apply `api/supabase/migrations/20261205193000_quickstart_x_usage.sql` and deploy
   the dashboard entitlement webhook and Trigger reconciliation tasks. Regenerate
   DB types independently in every affected sibling. No general usage RPC changes.
2. On the **billing product** (not its price), set `quickstart_x_post_limit` and
   `quickstart_x_link_post_limit` to the total/link columns in
   [Quickstart/pricing documentation](quickstart-x-limits.md). Verify all eight
   products, test/live mode IDs, `social_post_limit`, and the legacy/addon product
   environment IDs in both dashboard and Trigger. Legacy products must have
   **neither** X key. Custom/enterprise products can omit both or set both.
   Values must be canonical nonnegative integers, links <= total. Partial,
   negative, fractional, empty, overflow, or malformed values fail closed.
   Never infer entitlements from dollar amounts or configure legacy caps.
3. Deploy live recording with `QUICKSTART_X_ENFORCEMENT_ENABLED` absent/false.
   This bypasses admission limits, **not** entitlement verification or the
   durable publication safety ledger. Drain pre-ledger posting workers before
   initializing history. Keep this flag configured consistently across workers.
4. Run `reconcile-quickstart-x-entitlements` with `{}` (all billed teams) or
   `{ "team_id": "team_..." }`. A scheduled reconciliation runs hourly;
   publishing refreshes current Stripe state before every reservation. Billing
   webhooks read current subscriptions rather than event snapshots and retry
   entitlement-sync errors. Failed lookups never create an uncapped window.
5. Run `backfill-quickstart-x-usage` with `{ "dry_run": true }`, optionally
   `team_id`, `batch_size` (1–500), `max_batches` (1–100). Follow returned `resume`
   checkpoints or `team_after` until both are null. Retain `dry_run` and
   `accept_caption_reconstruction` on every continuation. A changed billing
   period requires restarting that team's pass. Reruns are safe.
6. Review missing provider IDs, post/account metadata, historical caption edits,
   credential-mode changes, and premium-status changes. Captions come from the
   post and account/platform overrides, never require stored X request logs.
   Deleted source records cannot be recovered; compare exports where available.
   Do not enable enforcement with unresolved history. Approve reconstruction
   limitations explicitly, then run with `dry_run: false` and
   `accept_caption_reconstruction: true`. Only complete, error-free passes set
   `backfilled_at`. Never manually clamp over-cap historical counts.
7. Review `get_quickstart_x_usage(team_id)`. Enable each verified current window
   with service-role SQL (replace the ID):

   ```sql
   UPDATE public.quickstart_x_usage_windows
   SET enforcement_enabled = true
   WHERE team_id = 'team_...' AND start_at <= now() AND end_at > now()
     AND backfilled_at IS NOT NULL;
   ```

   Set `QUICKSTART_X_ENFORCEMENT_ENABLED=true`. First-time teams default to
   recording-only until initialized. Later billing periods inherit an initialized
   team's enforcement gate: all publications in those new periods pass through
   the live ledger, so no historical reset/backfill gap is introduced on renewal.

8. Monitor `quota_total` vs `quota_link` result/webhook details, lookup failures,
   backfill errors, and `reserved`/`submitting`/`ambiguous` operations. Numeric
   quota details include `cap` and `reset_at`. The billing page distinguishes
   unavailable quota state from verified uncapped plans.

## Idempotency and reconciliation

The live logical operation is post + account, independent of Trigger attempts.
Each successful account publication consumes one slot. Team advisory locks
serialize both live operations and history. Availability counts finalized usage
plus **all holds**, including uncertain submissions. Backfill deduplicates account

- provider post ID and folds known live successes into their original operation.

A live operation belongs to the period when admitted, even if its response or
result saving crosses the boundary. Backfill recognizes existing ledger identity
across periods. Pre-ledger history uses result creation time as its best available
publication timestamp; report boundary uncertainty when reviewing exports.

The database does **not** guarantee exactly-once external delivery. The worker
records `submitting` before calling X. A crash/timeout after that point can leave
a tweet published without a known provider ID. Its capacity remains held; retries
do not submit again. A crash before submission may also retain a conservative
hold. Never expire holds solely by age. Confirmed X 4xx rejection (except 408),
or failure before the tweet request, releases capacity. Transport/5xx uncertainty
does not. A known provider success is returned even if ledger finalization fails,
so saving its result permits later backfill reconciliation.

Use `reconcile-quickstart-x-publication` only after inspecting provider evidence:

```json
{
  "operation_id": 123,
  "outcome": "published",
  "provider_post_id": "...",
  "evidence": "Operator investigation / provider response reference"
}
```

Or use `outcome: "not_published"` only with definitive evidence. The task stores
the evidence in the ledger. A published operation replays its saved provider
success on a later retry; reconciliation itself does not send a tweet or change
general billing. Backfill automatically reconciles holds with matching saved
successes. Review result/webhook recovery separately when an entire worker died
before saving a result. Restrict these tasks and all mutation RPCs to operators/
service-role; only authorized team aggregates are readable by dashboard users.

## Verification

From `api/`, run the DB integration tests against a disposable migrated instance:
`QUICKSTART_X_TEST_DATABASE_URL=postgresql://... bun run test -- src/usage/quickstart-x-usage.spec.ts`.
Run each sibling's lint, typecheck, and tests inside that sibling. Never run a
database reset against production or another developer's existing local volume.
