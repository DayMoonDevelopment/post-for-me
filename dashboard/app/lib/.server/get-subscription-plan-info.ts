import type Stripe from "stripe";
import {
  STRIPE_API_PRODUCT_ID,
  NEW_PRICING_TIER_PRODUCT_IDS,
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
export async function getSubscriptionPlanInfo(
  subscription: Stripe.Subscription | null,
): Promise<PlanInfo> {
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
    if (NEW_PRICING_TIER_PRODUCT_IDS.includes(productId)) {
      const tier = await getPricingTier(productId);
      if (tier) {
        return {
          isLegacy: false,
          isNewPricing: true,
          productId: tier.productId,
          planName: tier.name,
          postLimit: tier.posts,
          price: tier.price,
          includesSystemCredentials: true,
        };
      }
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
