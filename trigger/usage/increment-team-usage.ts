import { createClient } from "@supabase/supabase-js";
import { logger, task } from "@trigger.dev/sdk";
import Stripe from "stripe";
import { Database } from "../supabase.types";
import { resolveProductLimits } from "./product-limits";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);

const supabaseClient = createClient<Database>(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
);

export type IncrementTeamUsagePayload = {
  team_id: string;
  stripe_customer_id: string;
};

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

const getSocialPostLimit = async (item: Stripe.SubscriptionItem) => {
  const product = await getSubscriptionItemProduct(item);
  const plan = await resolveProductLimits(supabaseClient, product.metadata);
  if (plan.post_limit === null)
    throw new Error("Plan has no general post allowance");
  return { limit: plan.post_limit, limitId: plan.id };
};

export const incrementTeamUsage = task({
  id: "increment-team-usage",
  maxDuration: 300,
  retry: { maxAttempts: 2 },
  run: async (payload: IncrementTeamUsagePayload) => {
    const { team_id, stripe_customer_id } = payload;

    const subscriptions = await stripe.subscriptions.list({
      customer: stripe_customer_id,
      status: "active",
      limit: 1,
    });

    const subscription: Stripe.Subscription | undefined = subscriptions.data[0];

    if (!subscription) {
      throw new Error("No active subscription found");
    }

    const subscriptionItem = subscription.items.data.find(
      (item) =>
        (typeof item.price.product === "string"
          ? item.price.product
          : item.price.product.id) !==
        process.env.STRIPE_CREDS_ADDON_PRODUCT_ID,
    );

    if (!subscriptionItem) {
      throw new Error("No subscription items found");
    }

    const { limit, limitId } = await getSocialPostLimit(subscriptionItem);

    const startAt = new Date(
      subscriptionItem.current_period_start * 1000,
    ).toISOString();
    const endAt = new Date(
      subscriptionItem.current_period_end * 1000,
    ).toISOString();

    const { data: count, error } = await supabaseClient.rpc(
      "increment_team_usage_from_limit",
      {
        p_team_id: team_id,
        p_limit_id: limitId,
        p_start_at: startAt,
        p_end_at: endAt,
      },
    );

    if (error) {
      throw error;
    }

    logger.info("Incremented team usage", {
      team_id,
      stripe_customer_id,
      subscription_id: subscription.id,
      count,
      limit,
      start_at: startAt,
      end_at: endAt,
    });

    return {
      count,
      limit,
      start_at: startAt,
      end_at: endAt,
      subscription_id: subscription.id,
    };
  },
});
