// Keep policy selection aligned with Trigger. Webhooks supply an exact subscription ID;
// operator reconciliation can still resolve the current subscription by customer.
import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";
import { ProductLimitConfigurationError } from "./product-limits";

// Supabase's SQL RETURNS TABLE generator does not preserve nullable columns.
export type QuickstartXUsage = Omit<
  Database["public"]["Functions"]["get_current_x_credit_usage"]["Returns"][number],
  "total_limit" | "link_limit"
> & {
  total_limit: number | null;
  link_limit: number | null;
};

/** Read current Stripe state, never a webhook's potentially stale snapshot. */
async function resolveStripeCreditUsagePeriod(
  stripe: Stripe,
  customerId: string,
  subscriptionId?: string,
) {
  let id = subscriptionId;
  if (!id) {
    const subscriptions = await stripe.subscriptions.list({
      customer: customerId,
      status: "all",
      limit: 100,
    });
    const active = subscriptions.data.filter(
      (s) => s.status === "active" || s.status === "trialing",
    );
    if (subscriptions.has_more || active.length > 1)
      throw new ProductLimitConfigurationError(
        "Cannot verify a unique active billing subscription",
      );
    if (active.length === 0) return null;
    id = active[0].id;
  }
  const subscription = await stripe.subscriptions.retrieve(id, {
    expand: ["items.data.price.product"],
  });
  const customer = subscription.customer;
  if ((typeof customer === "string" ? customer : customer.id) !== customerId)
    throw new Error("Stripe subscription belongs to a different customer");
  if (subscription.status !== "active" && subscription.status !== "trialing") {
    if (subscriptionId) return null;
    throw new Error(
      "Billing subscription changed during social credit usage period sync",
    );
  }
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
    if (id === process.env.STRIPE_CREDS_ADDON_PRODUCT_ID) continue;
    const product =
      typeof item.price.product === "string"
        ? await stripe.products.retrieve(id)
        : item.price.product;
    if ("deleted" in product && product.deleted)
      throw new ProductLimitConfigurationError(
        "Deleted billing subscription product",
      );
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
    throw new ProductLimitConfigurationError(
      "Cannot verify a unique Stripe product for the credit policy",
    );
  const { item, product } = candidates[0];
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
    throw new Error("Invalid active billing period");
  }
  return {
    subscriptionId: subscription.id,
    start: new Date(start * 1000).toISOString(),
    end: new Date(end * 1000).toISOString(),
    status: subscription.status,
    metadata: product.metadata,
    productId: product.id,
    requireUncapped: product.id === process.env.STRIPE_API_PRODUCT_ID,
  };
}

export async function syncTeamSocialCreditUsagePeriod(
  supabase: SupabaseClient<Database>,
  stripe: Stripe,
  teamId: string,
  customerId: string,
  subscriptionId?: string,
) {
  const observedAt = new Date().toISOString();
  let usagePeriod: Awaited<ReturnType<typeof resolveStripeCreditUsagePeriod>>;
  try {
    usagePeriod = await resolveStripeCreditUsagePeriod(
      stripe,
      customerId,
      subscriptionId,
    );
  } catch (error) {
    if (error instanceof ProductLimitConfigurationError) {
      const { error: syncError } = await supabase.rpc(
        "sync_team_social_credit_usage_period",
        {
          p_team_id: teamId,
          p_status: "unavailable",
          p_observed_at: observedAt,
          ...(subscriptionId && { p_stripe_subscription_id: subscriptionId }),
        },
      );
      if (syncError) throw syncError;
    }
    throw error;
  }
  const { data, error } = await supabase.rpc(
    "sync_team_social_credit_usage_period",
    {
      p_team_id: teamId,
      p_status: usagePeriod?.status ?? "inactive",
      p_observed_at: observedAt,
      ...(usagePeriod
        ? { p_stripe_subscription_id: usagePeriod.subscriptionId }
        : subscriptionId && { p_stripe_subscription_id: subscriptionId }),
      ...(usagePeriod && {
        p_start_at: usagePeriod.start,
        p_end_at: usagePeriod.end,
        p_credit_code: usagePeriod.metadata.limit_code,
        p_credit_version: usagePeriod.metadata.limit_version_key ?? "v1",
        p_require_uncapped: usagePeriod.requireUncapped,
        p_stripe_product_id: usagePeriod.productId,
      }),
    },
  );
  if (error) throw error;
  if (data === "unavailable")
    throw new ProductLimitConfigurationError(
      "Stripe product does not select an eligible credit catalog pair",
    );
  return { usagePeriod, applied: data !== "stale" };
}
