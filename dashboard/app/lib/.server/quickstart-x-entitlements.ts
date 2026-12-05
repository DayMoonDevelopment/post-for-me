// Vendored from trigger/usage/quickstart-x-entitlements.ts. Keep the metadata
// code/catalog contract and current-Stripe-state resolution identical in both siblings.
import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";
import { resolveProductLimits } from "./product-limits";

// Supabase's SQL RETURNS TABLE generator does not preserve nullable columns.
export type QuickstartXUsage = Omit<
  Database["public"]["Functions"]["get_quickstart_x_usage"]["Returns"][number],
  "total_limit" | "link_limit" | "backfilled_at"
> & {
  total_limit: number | null;
  link_limit: number | null;
  backfilled_at: string | null;
};

/** Read current Stripe state, never a webhook's potentially stale snapshot. */
export async function resolveXEntitlements(
  stripe: Stripe,
  customerId: string,
  supabase: SupabaseClient<Database>,
) {
  const observedAt = new Date().toISOString();
  const subscriptions = await stripe.subscriptions.list({
    customer: customerId,
    status: "all",
    limit: 100,
  });
  const active = subscriptions.data.filter(
    (s) => s.status === "active" || s.status === "trialing",
  );
  if (subscriptions.has_more || active.length !== 1)
    throw new Error("Cannot verify a unique active X subscription");
  const subscription = await stripe.subscriptions.retrieve(active[0].id);
  if (subscription.status !== "active" && subscription.status !== "trialing")
    throw new Error("X subscription is inactive");
  const candidates: {
    item: Stripe.SubscriptionItem;
    product: Stripe.Product;
  }[] = [];
  const products: { item: Stripe.SubscriptionItem; product: Stripe.Product }[] =
    [];
  for (const item of subscription.items.data) {
    const id =
      typeof item.price.product === "string"
        ? item.price.product
        : item.price.product.id;
    const product = await stripe.products.retrieve(id);
    if ("deleted" in product && product.deleted)
      throw new Error("Deleted X subscription product");
    if (id !== process.env.STRIPE_CREDS_ADDON_PRODUCT_ID)
      products.push({ item, product });
    if (
      id === process.env.STRIPE_API_PRODUCT_ID ||
      product.metadata.limit_code !== undefined
    ) {
      candidates.push({ item, product });
    }
  }
  // A single custom product still requires an explicit catalog code. Only a
  // verified catalog record with null X caps is uncapped.
  if (candidates.length === 0 && products.length === 1)
    candidates.push(products[0]);
  if (candidates.length !== 1)
    throw new Error("Cannot verify a unique X entitlement product");
  const { item, product } = candidates[0];
  const plan = await resolveProductLimits(supabase, product.metadata);
  if (
    product.id === process.env.STRIPE_API_PRODUCT_ID &&
    plan.x_post_limit !== null
  )
    throw new Error("Legacy products must be uncapped");
  const limits = {
    total: plan.x_post_limit,
    links: plan.x_link_post_limit,
    limitId: plan.id,
  };
  const start = item.current_period_start;
  const end = item.current_period_end;
  const now = Date.now() / 1000;
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start > now ||
    end <= now ||
    end <= start
  ) {
    throw new Error("Invalid active X billing period");
  }
  return {
    subscriptionId: subscription.id,
    start: new Date(start * 1000).toISOString(),
    end: new Date(end * 1000).toISOString(),
    observedAt,
    ...limits,
  };
}

export async function syncXEntitlements(
  supabase: SupabaseClient<Database>,
  stripe: Stripe,
  teamId: string,
  customerId: string,
) {
  const entitlement = await resolveXEntitlements(stripe, customerId, supabase);
  const { data, error } = await supabase.rpc(
    "sync_quickstart_x_window_from_limit",
    {
      p_team_id: teamId,
      p_subscription_id: entitlement.subscriptionId,
      p_start_at: entitlement.start,
      p_end_at: entitlement.end,
      p_limit_id: entitlement.limitId,
      p_observed_at: entitlement.observedAt,
    },
  );
  if (error) throw error;
  return { ...entitlement, windowId: data };
}
