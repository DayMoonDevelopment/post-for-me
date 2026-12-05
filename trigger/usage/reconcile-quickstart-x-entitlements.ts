import { createClient } from "@supabase/supabase-js";
import { logger, schedules, task } from "@trigger.dev/sdk";
import Stripe from "stripe";
import type { Database } from "../supabase.types";
import { syncXEntitlements } from "./quickstart-x-entitlements";

export const reconcileQuickstartXEntitlements = task({
  id: "reconcile-quickstart-x-entitlements",
  retry: { maxAttempts: 1 },
  maxDuration: 3600,
  run: async (payload: { team_id?: string } = {}) => {
    const db = createClient<Database>(
      process.env.SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
    );
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
    let cursor = "";
    let synced = 0;
    let failed = 0;
    while (true) {
      let query = db
        .from("teams")
        .select("id,stripe_customer_id")
        .not("stripe_customer_id", "is", null)
        .gt("id", cursor)
        .order("id")
        .limit(100);
      if (payload.team_id) query = query.eq("id", payload.team_id);
      const { data, error } = await query;
      if (error) throw error;
      for (const team of data) {
        try {
          await syncXEntitlements(
            db,
            stripe,
            team.id,
            team.stripe_customer_id!,
          );
          synced++;
        } catch (error) {
          failed++;
          logger.error(
            "X entitlement reconciliation failed (publishing remains fail-closed)",
            { teamId: team.id, error },
          );
        }
      }
      if (data.length < 100) break;
      cursor = data[data.length - 1].id;
    }
    return { synced, failed };
  },
});

export const scheduledXEntitlements = schedules.task({
  id: "scheduled-quickstart-x-entitlements",
  cron: "17 * * * *",
  run: async () => reconcileQuickstartXEntitlements.trigger({}),
});
