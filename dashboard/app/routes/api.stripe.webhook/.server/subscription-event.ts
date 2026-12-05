import { updateAPIKeyAccess } from "~/lib/.server/update-api-key-access.request";
import { stripe } from "~/lib/.server/stripe";

import { trackSubscriptionLifecycle } from "./subscription-lifecycle-tracking";
import { syncTeamUsageLimitOnUpgrade } from "./sync-usage-limit";
import { syncXEntitlements } from "~/lib/.server/quickstart-x-entitlements";
import { resolveTeam } from "./subscription-lifecycle-tracking";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Stripe } from "stripe";
import type { Database } from "~/lib/.server/database.types";

export async function handleSubscriptionEvent(
  event:
    | Stripe.CustomerSubscriptionCreatedEvent
    | Stripe.CustomerSubscriptionUpdatedEvent
    | Stripe.CustomerSubscriptionDeletedEvent,
  supabaseServiceRole: SupabaseClient<Database>,
) {
  const subscription = event.data.object;
  const customerId = subscription.customer as string;
  // Retried events can contain a delinquent status from before payment recovery.
  const currentSubscription = await stripe.subscriptions.retrieve(
    subscription.id,
  );
  const isSubscriptionActive =
    currentSubscription.status === "active" ||
    currentSubscription.status === "trialing";

  // Toggle API key access based on the current Stripe subscription status.
  await updateAPIKeyAccess(
    {
      stripeCustomerId: customerId,
      enabled: isSubscriptionActive,
    },
    supabaseServiceRole,
  );

  // Unlike analytics, entitlement synchronization must be retried on failure.
  // Refresh from Stripe rather than applying possibly out-of-order event data.
  if (isSubscriptionActive) {
    const team = await resolveTeam(currentSubscription, supabaseServiceRole);
    if (!team)
      throw new Error("Cannot resolve team for X entitlement synchronization");
    await syncXEntitlements(supabaseServiceRole, stripe, team.id, customerId);
  }

  // Lifecycle analytics. Best-effort: never let a tracking failure break the
  // Unkey side effect above or the webhook response.
  try {
    await trackSubscriptionLifecycle(event, supabaseServiceRole);
  } catch (error) {
    console.error("Failed to track subscription lifecycle in PostHog:", error);
  }

  // Apply a mid-period tier upgrade's raised cap immediately, and release any
  // now-stale usage-based-upgrade schedule. Best-effort: never let this break
  // the Unkey side effect above or the webhook response.
  if (event.type === "customer.subscription.updated") {
    try {
      await syncTeamUsageLimitOnUpgrade(subscription, supabaseServiceRole);
    } catch (error) {
      console.error("Failed to sync team usage limit on upgrade:", error);
    }
  }
}
