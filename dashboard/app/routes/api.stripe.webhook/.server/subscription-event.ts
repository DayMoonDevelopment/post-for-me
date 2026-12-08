import { updateAPIKeyAccess } from "~/lib/.server/update-api-key-access.request";
import { stripe } from "~/lib/.server/stripe";

import { trackSubscriptionLifecycle } from "./subscription-lifecycle-tracking";
import { syncTeamEntitlement } from "~/lib/.server/quickstart-x-entitlements";
import { syncTeamUsageLimitOnUpgrade } from "./sync-usage-limit";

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
  const customerId =
    typeof subscription.customer === "string"
      ? subscription.customer
      : subscription.customer.id;
  // Access depends only on current Stripe status, never the credit catalog.
  const access = async () => {
    const [active, trialing] = await Promise.all([
      stripe.subscriptions.list({
        customer: customerId,
        status: "active",
        limit: 1,
      }),
      stripe.subscriptions.list({
        customer: customerId,
        status: "trialing",
        limit: 1,
      }),
    ]);
    await updateAPIKeyAccess(
      {
        stripeCustomerId: customerId,
        enabled: active.data.length > 0 || trialing.data.length > 0,
      },
      supabaseServiceRole,
      { retryOnError: true },
    );
  };
  const credits = async () => {
    const { data: team, error } = await supabaseServiceRole
      .from("teams")
      .select("id")
      .eq("stripe_customer_id", customerId)
      .maybeSingle();
    if (error) throw error;
    if (!team)
      throw new Error("Cannot resolve team for entitlement synchronization");
    await syncTeamEntitlement(
      supabaseServiceRole,
      stripe,
      team.id,
      customerId,
      { syncLegacyX: true },
    );
  };
  const results = await Promise.allSettled([access(), credits()]);
  const failures = results.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : [],
  );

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
  if (failures.length === 1) throw failures[0];
  if (failures.length)
    throw new AggregateError(
      failures,
      "Stripe access and entitlement sync failed",
    );
}
