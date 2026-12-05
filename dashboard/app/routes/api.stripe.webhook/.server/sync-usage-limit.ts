import { stripe } from "~/lib/.server/stripe";
import { resolveProductLimits } from "~/lib/.server/product-limits";
import {
  releaseSchedulesForCustomer,
  SCHEDULE_TYPE,
} from "~/lib/.server/subscription-schedules";

import { resolveTeam } from "./subscription-lifecycle-tracking";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Stripe } from "stripe";
import type { Database } from "~/lib/.server/database.types";

type UsageWindow =
  Database["public"]["Tables"]["social_post_team_usage"]["Row"];

// Resolve the billing product's limit_code using the same catalog contract as
// Trigger's increment and backfill tasks. Numeric window limits are snapshots.
const getSubscriptionItemProduct = async (
  item: Stripe.SubscriptionItem,
): Promise<Stripe.Product> => {
  const product = item.price.product;
  const productId = typeof product === "string" ? product : product.id;

  const retrievedProduct = await stripe.products.retrieve(productId);

  if ("deleted" in retrievedProduct && retrievedProduct.deleted) {
    throw new Error("Subscription product is deleted");
  }

  return retrievedProduct;
};

const getSubscriptionLimitDetails = async (
  subscription: Stripe.Subscription,
  supabase: SupabaseClient<Database>,
): Promise<{
  limit: number;
  limitId: string;
  item: Stripe.SubscriptionItem;
}> => {
  for (const item of subscription.items.data) {
    const product = await getSubscriptionItemProduct(item);
    if (product.id === process.env.STRIPE_CREDS_ADDON_PRODUCT_ID) continue;
    const plan = await resolveProductLimits(supabase, product.metadata);
    if (plan.post_limit !== null) {
      return { limit: plan.post_limit, limitId: plan.id, item };
    }
  }

  throw new Error("No subscription item has a general post allowance");
};

const getLatestUsageWindow = async (
  teamId: string,
  supabaseServiceRole: SupabaseClient<Database>,
): Promise<UsageWindow | null> => {
  const { data, error } = await supabaseServiceRole
    .from("social_post_team_usage")
    .select("team_id, count, limit, limit_id, start_at, end_at")
    .eq("team_id", teamId)
    .order("end_at", { ascending: false })
    .order("start_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw error;
  }

  return data;
};

/**
 * Apply a mid-period Stripe tier upgrade to the team's currently open usage
 * window immediately, instead of leaving it flagged "exceeded" against the
 * old cap until the window rolls over. Also releases any pending
 * `usage_based_upgrade` schedule (see trigger/usage/process-usage-limits.ts) for
 * the customer, since the manual upgrade this webhook just applied makes
 * that scheduled bump redundant.
 *
 * Downgrades are intentionally left alone — nothing writes `limit` on a
 * downgrade today, so this only ever raises the cap, never lowers it.
 */
export async function syncTeamUsageLimitOnUpgrade(
  subscription: Stripe.Subscription,
  supabaseServiceRole: SupabaseClient<Database>,
): Promise<void> {
  const team = await resolveTeam(subscription, supabaseServiceRole);

  if (!team) {
    return;
  }

  let newLimit: number;
  let limitId: string;
  try {
    ({ limit: newLimit, limitId } = await getSubscriptionLimitDetails(
      subscription,
      supabaseServiceRole,
    ));
  } catch (error) {
    console.error(
      "Could not resolve product limit_code for subscription, skipping usage limit sync:",
      error,
    );
    return;
  }

  const window = await getLatestUsageWindow(team.id, supabaseServiceRole);

  if (!window) {
    return;
  }

  const isOpen = new Date(window.end_at).getTime() > Date.now();
  if (!isOpen) {
    return;
  }

  if (newLimit < window.limit) {
    return;
  }

  const { error: updateError } = await supabaseServiceRole
    .from("social_post_team_usage")
    .update({ limit: newLimit, limit_id: limitId })
    // An increment or another webhook may have already applied a larger plan.
    .lte("limit", newLimit)
    .eq("team_id", team.id)
    .eq("start_at", window.start_at)
    .eq("end_at", window.end_at);

  if (updateError) {
    throw updateError;
  }

  if (newLimit === window.limit) return;

  const customerId = subscription.customer as string;
  await releaseSchedulesForCustomer({
    stripeCustomerId: customerId,
    criteria: { mode: "matching", type: SCHEDULE_TYPE.USAGE_BASED_UPGRADE },
  });

  console.log("Applied mid-period usage limit upgrade", {
    team_id: team.id,
    previous_limit: window.limit,
    new_limit: newLimit,
  });
}
