import { logger, task } from "@trigger.dev/sdk";
import type Stripe from "stripe";
import {
  bucketUsageWindows,
  getActiveScheduleForSubscription,
  getDefaultPriceId,
  getProductIdFromPrice,
  hasScheduledCancellation,
  isUpgradeExempt,
  processWarningWindow,
  SCHEDULE_METADATA_KEY,
  SCHEDULE_TYPE,
  sendSubscriptionAlert,
  stripe,
  supabaseClient,
  trackUpgradeScheduled,
  USAGE_WARNING_THRESHOLDS,
  type TeamUsageWindow,
  type UpgradeTier,
  type WarningPlan,
} from "./process-usage-limits";
import { policyKey, selectPolicyUpgrade } from "./social-credit-upgrade";

const schedulePolicyUpgrade = async ({
  subscription,
  currentPlanItem,
  currentPeriodEnd,
  existingSchedule,
  nextPriceId,
}: {
  subscription: Stripe.Subscription;
  currentPlanItem: Stripe.SubscriptionItem;
  currentPeriodEnd: number;
  existingSchedule: Stripe.SubscriptionSchedule | null;
  nextPriceId: string;
}): Promise<void> => {
  const schedule =
    existingSchedule ??
    (await stripe.subscriptionSchedules.create({
      from_subscription: subscription.id,
    }));
  const firstPhase = existingSchedule
    ? schedule.phases.find(
        ({ start_date, end_date }) =>
          end_date === currentPeriodEnd && start_date < currentPeriodEnd,
      )
    : schedule.phases[0];
  if (!firstPhase)
    throw new Error("Missing current phase for social credit upgrade");

  const currentItems = subscription.items.data.map((item) => ({
    price: item.price.id,
    quantity: item.quantity ?? 1,
  }));
  const nextItems = subscription.items.data.map((item, index) => ({
    ...currentItems[index],
    price: item.id === currentPlanItem.id ? nextPriceId : item.price.id,
  }));
  await stripe.subscriptionSchedules.update(schedule.id, {
    metadata: { [SCHEDULE_METADATA_KEY]: SCHEDULE_TYPE.USAGE_BASED_UPGRADE },
    end_behavior: "release",
    phases: [
      {
        start_date: firstPhase.start_date,
        end_date: currentPeriodEnd,
        items: currentItems,
        proration_behavior: "none",
      },
      {
        start_date: currentPeriodEnd,
        items: nextItems,
        proration_behavior: "none",
      },
    ],
  });
};

const getPolicyBillingContext = async (window: TeamUsageWindow) => {
  const customer = window.stripe_customer_id;
  if (!customer || isUpgradeExempt(window.team_id)) return;
  const { data: period, error: periodError } = await supabaseClient
    .from("team_social_credit_usage_periods")
    .select("credit_code,credit_version,credits_used")
    .eq("team_id", window.team_id)
    .eq("start_at", window.start_at)
    .eq("end_at", window.end_at)
    .maybeSingle();
  if (periodError) throw periodError;
  if (!period) return;
  const { data, error } = await supabaseClient
    .from("social_credit_policy")
    .select("*");
  if (error) throw error;
  const policies = new Map(data.map((p) => [policyKey(p.code, p.version), p]));
  const activeKey = policyKey(period.credit_code, period.credit_version);
  const active = policies.get(activeKey);
  if (!active || active.credits === null || active.credits !== window.limit)
    return;
  const keyOfProduct = (product: Stripe.Product) =>
    policyKey(
      product.metadata.limit_code,
      product.metadata.limit_version_key ?? "v1",
    );
  const subscriptions = await stripe.subscriptions.list({
    customer,
    status: "active",
    limit: 2,
    expand: ["data.items.data.price"],
  });
  if (subscriptions.has_more || subscriptions.data.length !== 1) return;
  const subscription = await stripe.subscriptions.retrieve(
    subscriptions.data[0].id,
    { expand: ["items.data.price.product"] },
  );
  if (subscription.status !== "active") return;
  if (hasScheduledCancellation(subscription)) return;
  const matched = subscription.items.data.filter(
    ({ price, current_period_start, current_period_end }) => {
      const product = price.product;
      return (
        typeof product !== "string" &&
        !product.deleted &&
        (!active.default_stripe_product_id ||
          product.id === active.default_stripe_product_id) &&
        keyOfProduct(product) === activeKey &&
        current_period_start * 1000 === Date.parse(window.start_at) &&
        current_period_end * 1000 === Date.parse(window.end_at)
      );
    },
  );
  if (matched.length !== 1) return;
  const [item] = matched;
  return {
    customer,
    period,
    policies,
    active,
    subscription,
    item,
    keyOfProduct,
  };
};

const resolvePolicyWarningPlan = async (
  window: TeamUsageWindow,
): Promise<WarningPlan | undefined> => {
  const context = await getPolicyBillingContext(window);
  if (!context) return;
  const { active, policies, item } = context;
  const product = item.price.product;
  const target = selectPolicyUpgrade(active, policies, window.limit + 1);
  let nextTier: UpgradeTier | null = null;
  if (target?.default_stripe_product_id) {
    try {
      const targetProduct = await stripe.products.retrieve(
        target.default_stripe_product_id,
      );
      if (
        !targetProduct.deleted &&
        targetProduct.active &&
        context.keyOfProduct(targetProduct) ===
          policyKey(target.code, target.version)
      ) {
        const price = await stripe.prices.retrieve(
          getDefaultPriceId(targetProduct),
        );
        nextTier = {
          productId: targetProduct.id,
          name: targetProduct.name,
          price: price.unit_amount === null ? null : price.unit_amount / 100,
          posts: target.credits,
        };
      }
    } catch (error) {
      // An unavailable suggested tier must not suppress the usage warning.
      logger.warn("Could not resolve suggested social credit tier", {
        teamId: window.team_id,
        error,
      });
    }
  }
  return {
    planInfo: {
      postLimit: window.limit,
      planName:
        typeof product === "string" || product.deleted ? null : product.name,
    },
    nextTier,
  };
};

const processPolicyUpgrade = async (window: TeamUsageWindow): Promise<void> => {
  const context = await getPolicyBillingContext(window);
  if (!context) return;
  const {
    customer,
    period,
    policies,
    active,
    subscription,
    item,
    keyOfProduct,
  } = context;
  if (
    active.credits === null ||
    !active.upgrade_to_code ||
    period.credits_used <= active.credits
  )
    return;
  const schedule = await getActiveScheduleForSubscription(
    customer,
    subscription.id,
  );
  let scheduledKey: string | undefined;
  let scheduledProductId: string | undefined;
  if (schedule) {
    if (
      schedule.metadata?.[SCHEDULE_METADATA_KEY] !==
      SCHEDULE_TYPE.USAGE_BASED_UPGRADE
    )
      return;
    const phase = schedule.phases.find(
      (p) => p.start_date >= item.current_period_end,
    );
    if (!phase) return;
    const candidates = [];
    for (const { price } of phase.items) {
      const id = await getProductIdFromPrice(price as string | Stripe.Price);
      if (!id || id === process.env.STRIPE_CREDS_ADDON_PRODUCT_ID) continue;
      const product = await stripe.products.retrieve(id);
      if (product.deleted) continue;
      const key = keyOfProduct(product);
      const policy = policies.get(key);
      if (
        policy &&
        (!policy.default_stripe_product_id ||
          policy.default_stripe_product_id === id)
      )
        candidates.push({ id, key });
    }
    if (candidates.length !== 1) return;
    scheduledKey = candidates[0].key;
    scheduledProductId = candidates[0].id;
  }
  const target = selectPolicyUpgrade(
    active,
    policies,
    period.credits_used,
    scheduledKey,
  );
  if (!target) return;
  if (
    !target.default_stripe_product_id ||
    target.default_stripe_product_id ===
      process.env.STRIPE_CREDS_ADDON_PRODUCT_ID
  )
    throw new Error(
      `No eligible Stripe product mapped to ${target.code}/${target.version}`,
    );
  const product = await stripe.products.retrieve(
    target.default_stripe_product_id,
  );
  if (
    product.deleted ||
    !product.active ||
    keyOfProduct(product) !== policyKey(target.code, target.version)
  )
    throw new Error(
      `Stripe product does not select ${target.code}/${target.version}`,
    );
  const price = await stripe.prices.retrieve(getDefaultPriceId(product));
  if (
    !price.active ||
    !price.recurring ||
    (await getProductIdFromPrice(price)) !== product.id ||
    price.currency !== item.price.currency ||
    price.recurring.interval !== item.price.recurring?.interval ||
    price.recurring.interval_count !== item.price.recurring?.interval_count
  )
    throw new Error(`Invalid recurring Stripe default price for ${product.id}`);
  const tier = {
    productId: product.id,
    name: product.name,
    price: price.unit_amount === null ? null : price.unit_amount / 100,
    posts: target.credits,
  };
  await schedulePolicyUpgrade({
    subscription,
    currentPlanItem: item,
    currentPeriodEnd: item.current_period_end,
    existingSchedule: schedule,
    nextPriceId: price.id,
  });
  const source = item.price.product;
  const sourceId = typeof source === "string" ? source : source.id;
  await sendSubscriptionAlert({
    teamId: window.team_id,
    teamName: window.team_name,
    usage: period.credits_used,
    currentLimit: active.credits,
    planInfo: {
      planName:
        typeof source === "string" || source.deleted ? null : source.name,
      postLimit: active.credits,
    },
    usageWindow: window,
    newTier: tier,
    message: `Usage exceeded the post allowance. ${tier.name} is scheduled for the next billing period.`,
  });
  await trackUpgradeScheduled({
    teamId: window.team_id,
    stripeCustomerId: customer,
    subscription,
    fromProductId: sourceId,
    fromPostLimit: active.credits,
    toTier: tier,
    previousScheduledProductId: scheduledProductId,
    previousScheduledLimit: scheduledKey
      ? (policies.get(scheduledKey)?.credits ?? null)
      : null,
    usage: period.credits_used,
    currentLimit: active.credits,
  });
};

export const runSocialCreditUsageLimits = async (): Promise<void> => {
  const { data, error } = await supabaseClient.rpc(
    "get_social_credit_periods_over_threshold",
    { p_threshold: Math.min(...USAGE_WARNING_THRESHOLDS) },
  );
  if (error) throw error;
  const { overLimitWindows, warningWindows } = bucketUsageWindows(data);
  for (const window of overLimitWindows) {
    try {
      await processPolicyUpgrade(window);
    } catch (error) {
      logger.error("Social credit policy upgrade failed", {
        teamId: window.team_id,
        error,
      });
    }
  }
  for (const window of warningWindows) {
    await processWarningWindow(window, resolvePolicyWarningPlan);
  }
};

// Manual until the legacy schedule is retired at cutover.
export const processSocialCreditUsageLimits = task({
  id: "process-social-credit-usage-limits",
  maxDuration: 3600,
  retry: { maxAttempts: 1 },
  run: runSocialCreditUsageLimits,
});
