# Team credit rollout

1. Apply `20261207120000_team_credit_usage.sql`. It is the only new migration;
   do not apply the superseded, unpublished branch migrations. The deployed
   general counter and Stripe metering remain unchanged. On Stripe products,
   configure `limit_code` and optional `limit_version_key` to select an exact
   `social_credits(code, version_key)` pair (including `legacy/v1` where appropriate).
   Omit `limit_version_key` to select `v1`; an empty or unknown value does not
   fall back. The credit catalog does not determine subscription or key access.
   From `dashboard/`, run `bun run ops/check-stripe-limit-codes.ts` with the
   target environment's Stripe and Supabase credentials and product IDs. The
   read-only check reports the expected code and actual code/version for every configured
   plan, including legacy and enterprise. Fix any mismatches on the Stripe
   **product** (not its price), then rerun until the check passes.
2. Deploy the API dispatcher before the posting workers. Drain or re-dispatch old
   jobs that lack project context. Leave `QUICKSTART_X_ENFORCEMENT_ENABLED` unset
   initially: the workers record credits without applying quota caps. Definitive X
   failures release reservations; uncertain submissions retain their holds to
   avoid duplicate sends and, under enforcement, overbooking.
3. Run the Trigger task `backfill-team-credit-usage` with `{}` for a dry run.
   Use `{"team_id":"…"}` to inspect one team. When satisfied, run with
   `{"dry_run":false}` to sync current credit assignments, import history, and verify
   completed windows. Keep the run options when passing the returned `resume`
   or `team_after` into the next run. If a billing window changes or a team
   reports errors, restart that team's scan after investigating; reruns dedupe
   by account and provider publication ID. The task does not write to Stripe.
4. Review every report before enabling enforcement. Saved X request text is
   preferred. Only pass `accept_caption_reconstruction: true` if you accept
   reconstructing missing text from current captions, overrides and premium
   status. Results may predate the ledger, historical project mode may differ,
   and deleted source records cannot be recovered. Historical media type is
   inferred from saved result media URLs; live classification uses the media
   selected for that destination. An incomplete import does
   not verify a window. Successful results can resolve uncertain X holds;
   release other holds only after confirming the provider did not publish.
5. Set `QUICKSTART_X_ENFORCEMENT_ENABLED=true` **on Trigger and Dashboard** only
   when ready. Trigger enforces the caps; Dashboard fetches and displays X
   usage only with its flag enabled. Keep the two environments in sync.
   New capped periods also start unverified: plan to backfill at renewal before
   allowing capped X publishes in the new window. Missing or unverified quota
   blocks only the affected Quickstart X destination. Turning the flag off
   stops cap checks without stopping credit recording. General credits never
   block publication.

Allocations use `namespace=post`, the provider enum, a content type of `image`,
`video`, or `text`, and `project_type=quickstart` or `white_label`. X links get
the `with_link` tag in either project type, but only Quickstart X consumes X
credits. Every consumed allocation counts toward general credits.
Successful live and historical publications link to the saved result through
`post_result_id`. Deleting that result clears the link without removing usage.

Stripe determines the assigned credit version, subscription status, and billing
dates. Cancellation clears the current assignment and leaves past usage intact.
Existing `USAGE_UPGRADE_EXEMPTIONS` behavior is unchanged.
