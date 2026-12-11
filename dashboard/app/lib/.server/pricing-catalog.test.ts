import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { rows, retrieve, single, db } = vi.hoisted(() => {
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_catalog");
  vi.stubEnv("SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("SUPABASE_ANON_KEY", "anon-test");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-test");
  vi.stubEnv("STRIPE_API_PRODUCT_ID", "prod_legacy");
  for (const tier of ["5K", "10K", "20K", "40K", "100K", "200K"]) {
    vi.stubEnv(`STRIPE_PRICING_TIER_${tier}_PRODUCT_ID`, undefined);
  }
  vi.stubEnv("STRIPE_PRICING_TIER_1K_PRODUCT_ID", "prod_small");
  vi.stubEnv("STRIPE_PRICING_TIER_2_5K_PRODUCT_ID", "prod_large");
  vi.stubEnv(
    "STRIPE_PRICING_TIER_ENTERPRISE_300K_PRODUCT_ID",
    "prod_enterprise",
  );
  const rows = new Map<string, number>();
  const retrieve = vi.fn(async (id: string) => ({
    id,
    metadata: { limit_code: `code-${id}` },
  }));
  const single = vi.fn(async (code: string) => ({
    data: rows.has(code)
      ? { code, version: "v1", credits: rows.get(code) }
      : null,
    error: rows.has(code) ? null : new Error("unknown code"),
  }));
  const db = {
    from: () => ({
      select: () => ({
        eq: (_column: string, code: string) => ({
          eq: () => ({ single: () => single(code) }),
        }),
      }),
    }),
  };
  return { rows, retrieve, single, db };
});
vi.mock("@supabase/supabase-js", () => ({ createClient: () => db }));
vi.mock("./stripe", () => ({ stripe: { products: { retrieve } } }));

import { getPricingTiers } from "./pricing-catalog";
import { getSubscriptionPlanInfo } from "./get-subscription-plan-info";
import { getNextTier } from "./pricing-tiers";
import type Stripe from "stripe";

beforeEach(() => {
  vi.stubEnv("SOCIAL_CREDIT_POLICY_ENFORCEMENT_ENABLED", "true");
  vi.clearAllMocks();
  rows.clear();
  rows.set("code-prod_small", 1234);
  rows.set("code-prod_large", 5678);
  rows.set("code-prod_enterprise", 345678);
});
afterAll(() => vi.unstubAllEnvs());

describe("database-backed pricing allowances", () => {
  it("keeps shadow billing independent of Stripe metadata and the ledger", async () => {
    vi.stubEnv("SOCIAL_CREDIT_POLICY_ENFORCEMENT_ENABLED", "false");
    rows.clear();
    expect((await getPricingTiers()).map((tier) => tier.posts)).toEqual([
      1000, 2500,
    ]);
    const sub = {
      items: { data: [{ price: { product: "prod_small" } }] },
    } as Stripe.Subscription;
    expect((await getSubscriptionPlanInfo(sub)).postLimit).toBe(1000);
    expect(retrieve).not.toHaveBeenCalled();
    expect(single).not.toHaveBeenCalled();
  });
  it("orders upgrades by catalog post allowance, not product environment slot", async () => {
    rows.set("code-prod_small", 9000);
    const tiers = await getPricingTiers();
    expect(tiers.map((tier) => tier.productId)).toEqual([
      "prod_large",
      "prod_small",
    ]);
    expect(getNextTier("prod_large", tiers)?.productId).toBe("prod_small");
  });
  it("uses product metadata to resolve non-hardcoded post allowances", async () => {
    const tiers = await getPricingTiers();
    expect(tiers.map((tier) => tier.posts)).toEqual([1234, 5678]);
    expect(single).toHaveBeenCalledWith("code-prod_small");
    expect(getNextTier("prod_small", tiers)?.posts).toBe(5678);
  });
  it("does not cache an old allowance across operations", async () => {
    await getPricingTiers();
    rows.set("code-prod_small", 4321);
    expect((await getPricingTiers())[0]?.posts).toBe(4321);
  });
  it("recognizes enterprise for display/access but never offers it for checkout", async () => {
    expect(
      (await getPricingTiers()).some(
        (tier) => tier.productId === "prod_enterprise",
      ),
    ).toBe(false);
    expect((await getPricingTiers(true)).at(-1)?.posts).toBe(345678);
  });
  it("plan information and analytics receive catalog post limits", async () => {
    const sub = {
      items: { data: [{ price: { product: "prod_small" } }] },
    } as Stripe.Subscription;
    expect((await getSubscriptionPlanInfo(sub)).postLimit).toBe(1234);
  });
  it("fails closed if a configured product code cannot be resolved", async () => {
    rows.delete("code-prod_large");
    await expect(getPricingTiers()).rejects.toThrow("unknown code");
  });
});
