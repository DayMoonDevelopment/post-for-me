import type Stripe from "stripe";
import {
  STRIPE_API_PRODUCT_ID,
  PRICING_PRODUCTS,
  ENTERPRISE_PRODUCTS,
} from "./stripe.constants";
import { getPricingTier } from "./pricing-catalog";

export type PlanInfo = {
  isLegacy: boolean;
  isNewPricing: boolean;
  productId: string | null;
  planName: string | null;
  postLimit: number | null;
  price: number | null;
  includesSystemCredentials: boolean;
};

/**
 * Extract plan information from a Stripe subscription
 */
export function getSubscriptionPlanIdentity(
  subscription: Stripe.Subscription | null,
): PlanInfo {
  if (!subscription) {
    return {
      isLegacy: false,
      isNewPricing: false,
      productId: null,
      planName: null,
      postLimit: null,
      price: null,
      includesSystemCredentials: false,
    };
  }

  // Check if subscription has any new pricing tier products
  for (const item of subscription.items.data) {
    const productId =
      typeof item.price.product === "string"
        ? item.price.product
        : item.price.product.id;
    const tier = [...PRICING_PRODUCTS, ...ENTERPRISE_PRODUCTS].find(
      (candidate) => candidate.productId === productId,
    );
    if (tier) {
      return {
        isLegacy: false,
        isNewPricing: true,
        productId: tier.productId,
        planName: tier.name,
        postLimit: null,
        price: tier.price,
        includesSystemCredentials: true,
      };
    }
  }

  // Check if subscription has legacy product
  const hasLegacyProduct = subscription.items.data.some(
    (item) =>
      (typeof item.price.product === "string"
        ? item.price.product
        : item.price.product.id) === STRIPE_API_PRODUCT_ID,
  );

  if (hasLegacyProduct) {
    return {
      isLegacy: true,
      isNewPricing: false,
      productId: STRIPE_API_PRODUCT_ID,
      planName: "Legacy Plan",
      postLimit: null,
      price: null,
      includesSystemCredentials: false,
    };
  }

  // Unknown subscription type
  return {
    isLegacy: false,
    isNewPricing: false,
    productId: null,
    planName: null,
    postLimit: null,
    price: null,
    includesSystemCredentials: false,
  };
}

export async function getSubscriptionPlanInfo(
  subscription: Stripe.Subscription | null,
): Promise<PlanInfo> {
  const plan = getSubscriptionPlanIdentity(subscription);
  if (plan.isNewPricing && plan.productId) {
    const tier = await getPricingTier(plan.productId);
    return { ...plan, postLimit: tier?.posts ?? null };
  }
  return plan;
}

/** Catalog problems must not omit the plan type used for feed authorization. */
export async function getSubscriptionKeyPlanMetadata(
  subscription: Stripe.Subscription,
): Promise<Record<string, string>> {
  const plan = getSubscriptionPlanIdentity(subscription);
  const metadata: Record<string, string> = {
    plan_type: plan.isNewPricing
      ? "new_pricing"
      : plan.isLegacy
        ? "legacy"
        : "unknown",
  };
  if (plan.productId) metadata.plan_product_id = plan.productId;
  if (plan.planName) metadata.plan_name = plan.planName;
  if (plan.isNewPricing && plan.productId) {
    try {
      const tier = await getPricingTier(plan.productId);
      if (tier) metadata.plan_post_limit = String(tier.posts);
    } catch (error) {
      console.warn("Could not resolve post allowance for API key metadata", {
        productId: plan.productId,
        error,
      });
    }
  }
  return metadata;
}
