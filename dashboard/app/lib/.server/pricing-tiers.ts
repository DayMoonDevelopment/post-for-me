import type { PricingTier } from "./pricing-catalog";
import type { PlanInfo } from "./get-subscription-plan-info";

// Resolves "the next tier" by sorted post-count rather than array index, so
// a tier missing its env var (dropped by PRICING_TIERS's filter) can never
// cause this to land on the wrong tier or desync from the trigger sibling's
// copy (trigger/usage/process-usage-limits.ts).
export function getNextTier(
  currentProductId: string | null,
  tiers: PricingTier[],
): PricingTier | null {
  if (!currentProductId) {
    return null;
  }

  const sorted = [...tiers].sort((a, b) => a.posts - b.posts);
  const currentIndex = sorted.findIndex(
    (tier) => tier.productId === currentProductId,
  );

  if (currentIndex === -1) {
    return null;
  }

  return sorted[currentIndex + 1] ?? null;
}

export type TierResolution =
  | { ok: true; tier: PricingTier }
  | { ok: false; error: string };

export function resolveTargetTier({
  tierIndexRaw,
  planInfo,
  tiers,
}: {
  tierIndexRaw: string;
  planInfo: PlanInfo | null;
  tiers: PricingTier[];
}): TierResolution {
  const tierIndex = parseInt(tierIndexRaw, 10);
  const tier = Number.isInteger(tierIndex) ? tiers[tierIndex] : undefined;

  if (!tier || !tier.productId) {
    return { ok: false, error: "Invalid tier selected" };
  }

  if (
    planInfo?.isNewPricing &&
    planInfo.postLimit != null &&
    tier.posts <= planInfo.postLimit
  ) {
    return {
      ok: false,
      error: "Selected tier is not an upgrade from your current plan",
    };
  }

  return { ok: true, tier };
}
