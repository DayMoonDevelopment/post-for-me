import { createClient } from "@supabase/supabase-js";
import { logger, task } from "@trigger.dev/sdk";
import Stripe from "stripe";
import twitterText from "twitter-text";
import { classifyXContent } from "../posting/platforms/twitter-post-client";
import type { Database, Json } from "../supabase.types";
import { resolveProductLimits } from "./product-limits";
import {
  resolveStripeCreditUsagePeriod,
  syncTeamSocialCreditUsagePeriod,
} from "./team-social-credit-usage-period";

const object = (value: Json | undefined) =>
  value && typeof value === "object" && !Array.isArray(value) ? value : null;

export function historicalXLink(
  details: Json,
  reconstruct?: () => { caption: string; premium: boolean } | null,
): boolean | undefined {
  const requests = object(details)?.requests;
  if (Array.isArray(requests)) {
    for (const request of [...requests].reverse()) {
      const text = object(object(request)?.postRequest)?.text;
      if (typeof text === "string")
        return twitterText.extractUrls(text).length > 0;
    }
  }
  const fallback = reconstruct?.();
  return fallback
    ? classifyXContent(fallback.caption, fallback.premium).hasLink
    : undefined;
}

type Checkpoint = {
  team_id: string;
  start: string;
  end: string;
  cutoff: string;
  result_after: string;
  unresolved: number;
  dry_run: boolean;
  accept_caption_reconstruction: boolean;
};

export const backfillTeamCreditUsage = task({
  id: "backfill-team-credit-usage",
  maxDuration: 3600,
  retry: { maxAttempts: 1 },
  run: async (
    payload: {
      team_id?: string;
      dry_run?: boolean;
      accept_caption_reconstruction?: boolean;
      team_after?: string;
      max_batches?: number;
      resume?: Checkpoint;
    } = {},
  ) => {
    const dryRun = payload.dry_run !== false;
    const reconstruct = payload.accept_caption_reconstruction === true;
    const resume = payload.resume;
    if (
      resume &&
      (resume.dry_run !== dryRun ||
        resume.accept_caption_reconstruction !== reconstruct ||
        payload.team_after ||
        (payload.team_id && payload.team_id !== resume.team_id))
    ) {
      throw new Error("Restart the team scan when changing backfill options");
    }
    const batchLimit = Math.max(
      1,
      Math.min(100, Math.trunc(payload.max_batches || 20)),
    );
    const db = createClient<Database>(
      process.env.SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
    );
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
    let query = db
      .from("teams")
      .select("id,stripe_customer_id")
      .order("id")
      .limit(50);
    if (payload.team_id) query = query.eq("id", payload.team_id);
    if (resume) query = query.gte("id", resume.team_id);
    else if (payload.team_after) query = query.gt("id", payload.team_after);
    const { data: teams, error } = await query;
    if (error) throw error;
    const reports: { team_id: string; status: string; unresolved: number }[] =
      [];
    const totals = {
      dry_run: dryRun,
      scanned: 0,
      recorded: 0,
      would_record: 0,
      existing: 0,
      reports,
    };
    let batches = 0;
    for (const team of teams) {
      let unresolved = resume?.team_id === team.id ? resume.unresolved : 0;
      try {
        const customer = team.stripe_customer_id;
        const sync =
          customer && !dryRun
            ? await syncTeamSocialCreditUsagePeriod(
                db,
                stripe,
                team.id,
                customer,
              )
            : null;
        if (sync && !sync.applied)
          throw new Error("Stale billing observation; retry this team");
        const usagePeriod =
          dryRun && customer
            ? await resolveStripeCreditUsagePeriod(stripe, customer)
            : sync?.usagePeriod;
        if (!usagePeriod) {
          reports.push({
            team_id: team.id,
            status: "no_current_billing_period",
            unresolved,
          });
          continue;
        }
        if (dryRun) {
          const plan = await resolveProductLimits(db, usagePeriod.metadata);
          if (
            plan.default_stripe_product_id &&
            plan.default_stripe_product_id !== usagePeriod.productId
          )
            throw new Error("Stripe product does not match the credit policy");
          if (
            usagePeriod.requireUncapped &&
            (plan.x_credits !== null || plan.x_link_credits !== null)
          )
            throw new Error("Legacy products must be uncapped");
        }
        const { start, end } = usagePeriod;
        const checkpoint = resume?.team_id === team.id ? resume : undefined;
        if (
          checkpoint &&
          (checkpoint.start !== start || checkpoint.end !== end)
        )
          throw new Error(
            "Billing period changed; restart this team without a checkpoint",
          );
        const cutoff = checkpoint?.cutoff ?? new Date().toISOString();
        let cursor = checkpoint?.result_after ?? "";
        const { data: usage, error: usageError } = await db
          .from("team_social_credit_usage_periods")
          .select("id")
          .eq("team_id", team.id)
          .eq("start_at", start)
          .eq("end_at", end)
          .maybeSingle();
        if (usageError || (!dryRun && !usage))
          throw usageError ?? new Error("Missing credit window");
        while (true) {
          const { data: results, error: resultError } = await db
            .from("social_post_results")
            .select(
              "id,provider_connection_id,provider_post_id,details,social_posts!inner(caption,projects!inner(team_id,is_system),social_post_configurations(caption,provider,provider_connection_id)),social_provider_connections(provider,social_provider_metadata)",
            )
            .eq("success", true)
            .eq("social_posts.projects.team_id", team.id)
            .gte("created_at", start)
            .lt("created_at", end)
            .lte("created_at", cutoff)
            .gt("id", cursor)
            .order("id")
            .limit(100);
          if (resultError) throw resultError;
          for (const result of results) {
            totals.scanned++;
            try {
              const account = result.social_provider_connections;
              const post = result.social_posts;
              const isX = account?.provider === "x";
              const link = isX
                ? historicalXLink(
                    result.details,
                    reconstruct
                      ? () => {
                          const premium = object(
                            account?.social_provider_metadata,
                          )?.has_platform_premium;
                          if (!account?.social_provider_metadata) return null;
                          const configs = post.social_post_configurations;
                          return {
                            caption:
                              configs.find(
                                (c) =>
                                  c.provider_connection_id ===
                                  result.provider_connection_id,
                              )?.caption ||
                              configs.find((c) => c.provider === "x")
                                ?.caption ||
                              post.caption,
                            premium: premium === true,
                          };
                        }
                      : undefined,
                  )
                : false;
              let status: string;
              if (usage) {
                const resultWrite = await db.rpc(
                  "record_historical_team_credit",
                  {
                    p_team_id: team.id,
                    p_usage_id: usage.id,
                    p_result_id: result.id,
                    // Undefined is not a valid named RPC argument; null requests ledger-only classification.
                    p_has_link: link ?? (null as unknown as boolean),
                    p_dry_run: dryRun,
                  },
                );
                if (resultWrite.error) throw resultWrite.error;
                status = resultWrite.data;
              } else {
                status = !result.provider_post_id
                  ? "missing_provider_id"
                  : !account
                    ? "missing_account"
                    : post.projects.is_system && link === undefined
                      ? "missing_x_classification"
                      : "recorded";
              }
              if (status === "existing") totals.existing++;
              else if (status === "recorded" || status === "reconciled") {
                if (dryRun) totals.would_record++;
                else totals.recorded++;
              } else throw new Error(status);
            } catch (error) {
              unresolved++;
              logger.warn("Unresolved historical publication", {
                teamId: team.id,
                resultId: result.id,
                error,
              });
            }
          }
          batches++;
          if (results.length < 100) break;
          cursor = results.at(-1)!.id;
          if (batches >= batchLimit)
            return {
              ...totals,
              resume: {
                team_id: team.id,
                start,
                end,
                cutoff,
                result_after: cursor,
                unresolved,
                dry_run: dryRun,
                accept_caption_reconstruction: reconstruct,
              } satisfies Checkpoint,
            };
        }
        const status = unresolved
          ? "unresolved"
          : dryRun
            ? "dry_run_complete"
            : "complete";
        reports.push({ team_id: team.id, status, unresolved });
      } catch (error) {
        logger.error("Team credit backfill incomplete; retry this team", {
          teamId: team.id,
          error,
        });
        reports.push({ team_id: team.id, status: "failed", unresolved });
      }
      if (batches >= batchLimit && !payload.team_id)
        return { ...totals, team_after: team.id };
    }
    return {
      ...totals,
      team_after: teams.length === 50 ? teams.at(-1)!.id : null,
    };
  },
});
