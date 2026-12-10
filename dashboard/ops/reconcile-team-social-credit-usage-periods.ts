import { createClient } from "@supabase/supabase-js";
import type { Database } from "../app/lib/.server/database.types";
import { syncTeamSocialCreditUsagePeriod } from "../app/lib/.server/team-social-credit-usage-period";
import { stripe } from "../app/lib/.server/stripe";

// Run after Stripe product metadata changes or to repair a missed webhook.
const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required");
}
const db = createClient<Database>(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
const teamId = process.argv[2];
let cursor = "";
let synced = 0;
let stale = 0;
let failed = 0;
while (true) {
  let query = db
    .from("teams")
    .select("id,stripe_customer_id")
    .not("stripe_customer_id", "is", null)
    .gt("id", cursor)
    .order("id")
    .limit(100);
  if (teamId) query = query.eq("id", teamId);
  const { data: teams, error } = await query;
  if (error) throw error;
  if (teamId && !teams.length && !cursor)
    throw new Error(`No billable team: ${teamId}`);
  for (const team of teams) {
    if (!team.stripe_customer_id) continue;
    try {
      const { applied } = await syncTeamSocialCreditUsagePeriod(
        db,
        stripe,
        team.id,
        team.stripe_customer_id,
      );
      if (applied) synced++;
      else stale++;
    } catch (error) {
      failed++;
      console.error("Social credit usage period sync failed", {
        teamId: team.id,
        error,
      });
    }
  }
  if (teams.length < 100) break;
  cursor = teams[teams.length - 1].id;
}
console.log({ synced, stale, failed });
process.exitCode = failed ? 1 : 0;
