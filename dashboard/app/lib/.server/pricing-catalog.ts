import { createClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";
import { stripe } from "./stripe";
import { resolveProductLimits } from "./product-limits";
import { PRICING_PRODUCTS, ENTERPRISE_PRODUCTS } from "./stripe.constants";
import { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } from "./supabase.constants";

export type PricingTier = {
  productId: string;
  name: string;
  price: number;
  posts: number;
};

export async function getPricingTier(
  productId: string,
): Promise<PricingTier | null> {
  const config = [...PRICING_PRODUCTS, ...ENTERPRISE_PRODUCTS].find(
    (p) => p.productId === productId,
  );
  if (!config) return null;
  return resolvePricingProduct(config);
}

async function resolvePricingProduct(
  config: (typeof PRICING_PRODUCTS)[number],
): Promise<PricingTier> {
  if (process.env.SOCIAL_CREDIT_POLICY_ENFORCEMENT_ENABLED !== "true")
    return config;

  const db = createClient<Database>(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
  const product = await stripe.products.retrieve(config.productId);
  if ("deleted" in product && product.deleted)
    throw new Error("Deleted pricing product");
  const limit = await resolveProductLimits(db, product.metadata);
  if (limit.credits === null)
    throw new Error("Pricing product has no post allowance");
  return { ...config, posts: limit.credits };
}

/** Resolve per operation; never retain stale allowances in a process-global cache. */
export async function getPricingTiers(
  includeEnterprise = false,
): Promise<PricingTier[]> {
  const products = includeEnterprise
    ? [...PRICING_PRODUCTS, ...ENTERPRISE_PRODUCTS]
    : PRICING_PRODUCTS;
  return (await Promise.all(products.map(resolvePricingProduct))).sort(
    (a, b) => a.posts - b.posts,
  );
}
