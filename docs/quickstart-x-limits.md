# Quickstart X publishing limits

During the shadow rollout usage is recorded but caps are not enforced by default.

Quickstart projects share a team's X allowance across all projects and accounts.
Each successful publication to an X account uses **one total X slot**. A post
whose final text contains at least one URL also uses **one linked-post slot**.
Linked posts are a **subset**, not extra or reserved capacity. Quote-tweet IDs
and media attachments alone do not count as links.

| Monthly plan | General posts | Total X posts | Of those, maximum with links |
| ------------ | ------------: | ------------: | ---------------------------: |
| $10          |         1,000 |           420 |                           20 |
| $25          |         2,500 |         1,050 |                           50 |
| $50          |         5,000 |         2,100 |                          100 |
| $75          |        10,000 |         3,150 |                          150 |
| $150         |        20,000 |         6,300 |                          300 |
| $300         |        40,000 |        12,600 |                          600 |
| $500         |       100,000 |        21,000 |                        1,000 |
| $1,000       |       200,000 |        42,000 |                        2,000 |

For example, the $10 plan allows 420 plain posts, 400 plain plus 20 linked
posts, or 419 plain plus one linked post. After 20 linked posts, plain posts
can continue until the total is 420. At 420, neither kind can publish.
Publishing one post to three X accounts uses three slots.

Capacity is first come, first served when publishing begins, not when a post is
created or scheduled. Pending publications reserve capacity. Only successful
publications become final usage. The billing page shows both usage and holds.
Caption overrides and X's premium/non-premium trimming apply before URL detection.

Limits reset with the subscription's active billing period, not the calendar
month. Mid-period upgrades increase limits without resetting usage. Scheduled
downgrades apply next period. Other destinations continue when an X account
fails its quota check. Hitting an X cap does **not** automatically upgrade a plan.

Legacy plans and products linked to an explicitly uncapped catalog record are uncapped. Custom-
credential projects and other platforms do not use these X caps. Existing
general post allowances and usage billing still apply. Custom/enterprise X
limits, when configured, come from `public.social_credit_policy` via the Stripe product's
`limit_code` and optional `limit_version_key` (default `v1`), not the plan price.
Missing codes and unknown pairs are
configuration errors, not unlimited allowances. General-post allowances use
the same catalog.

See [the rollout checklist](team-credit-rollout.md) for deployment prerequisites.
