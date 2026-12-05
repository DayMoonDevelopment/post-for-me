// Vendored from trigger/usage/quickstart-x-entitlements.ts. Keep the metadata
// contract and current-Stripe-state resolution identical in both siblings.
import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";

// Supabase's SQL RETURNS TABLE generator does not preserve nullable columns.
export type QuickstartXUsage = Omit<
  Database["public"]["Functions"]["get_quickstart_x_usage"]["Returns"][number],
  "total_limit" | "link_limit" | "backfilled_at"
> & {
  total_limit: number | null;
  link_limit: number | null;
  backfilled_at: string | null;
};

export function parseXLimits(metadata: Record<string, string>, legacy = false) {
  const total = metadata.quickstart_x_post_limit;
  const links = metadata.quickstart_x_link_post_limit;
  if (total === undefined && links === undefined) {
    return { total: null, links: null };
  }
  const valid = (value: string | undefined) =>
    value !== undefined &&
    /^(0|[1-9]\d*)$/.test(value) &&
    Number.isSafeInteger(Number(value)) &&
    Number(value) <= 2147483647;
  if (
    legacy ||
    !valid(total) ||
    !valid(links) ||
    Number(links) > Number(total)
  ) {
    throw new Error(
      "Invalid Quickstart X product metadata (legacy products must be uncapped)",
    );
  }
  return { total: Number(total), links: Number(links) };
}

/** Read current Stripe state, never a webhook's potentially stale snapshot. */
export async function resolveXEntitlements(stripe: Stripe, customerId: string) {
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
      product.metadata.social_post_limit !== undefined ||
      product.metadata.quickstart_x_post_limit !== undefined ||
      product.metadata.quickstart_x_link_post_limit !== undefined
    ) {
      candidates.push({ item, product });
    }
  }
  // A single custom billing product may intentionally have neither cap key nor
  // general-limit metadata. Absence is uncapped, not a price-derived default.
  if (candidates.length === 0 && products.length === 1)
    candidates.push(products[0]);
  if (candidates.length !== 1)
    throw new Error("Cannot verify a unique X entitlement product");
  const { item, product } = candidates[0];
  const limits = parseXLimits(
    product.metadata,
    product.id === process.env.STRIPE_API_PRODUCT_ID,
  );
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
  const entitlement = await resolveXEntitlements(stripe, customerId);
  const { data, error } = await supabase.rpc("sync_quickstart_x_window", {
    p_team_id: teamId,
    p_subscription_id: entitlement.subscriptionId,
    p_start_at: entitlement.start,
    p_end_at: entitlement.end,
    p_total_limit: entitlement.total ?? undefined,
    p_link_limit: entitlement.links ?? undefined,
    p_observed_at: entitlement.observedAt,
  });
  if (error) throw error;
  return { ...entitlement, windowId: data };
}
