import { createClient } from "@supabase/supabase-js";
import { logger, task } from "@trigger.dev/sdk";
import Stripe from "stripe";
import type { Database } from "../supabase.types";
import { classifyXContent } from "../posting/platforms/twitter-post-client";
import {
  resolveXEntitlements,
  syncXEntitlements,
} from "./quickstart-x-entitlements";

export type XBackfillCheckpoint = {
  team_id: string;
  result_after: string;
  start: string;
  end: string;
  cutoff: string;
  errors: number;
};

export function reconstructXCaption(
  caption: string,
  accountId: string,
  configurations: {
    caption: string | null;
    provider: string | null;
    provider_connection_id: string | null;
  }[],
) {
  // Same precedence/truthiness as process-post.ts, including empty overrides.
  return (
    configurations.find((c) => c.provider_connection_id === accountId)
      ?.caption ||
    configurations.find((c) => c.provider === "x")?.caption ||
    caption
  );
}

export const backfillQuickstartXUsage = task({
  id: "backfill-quickstart-x-usage",
  maxDuration: 3600,
  retry: { maxAttempts: 1 },
  run: async (
    payload: {
      team_id?: string;
      dry_run?: boolean;
      batch_size?: number;
      max_batches?: number;
      team_after?: string;
      resume?: XBackfillCheckpoint;
      accept_caption_reconstruction?: boolean;
    } = {},
  ) => {
    const dryRun = payload.dry_run !== false;
    const size = Math.max(1, Math.min(500, payload.batch_size ?? 100));
    const maxBatches = Math.max(1, Math.min(100, payload.max_batches ?? 20));
    const db = createClient<Database>(
      process.env.SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
    );
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
    const limitations =
      "Historical captions, overrides, project credential mode and account premium status may have changed. Deleted source data cannot be reconstructed. Pre-ledger publication time uses result.created_at; live operations retain admission-period attribution across rollover.";
    logger.warn(limitations);
    let teamQuery = db
      .from("teams")
      .select("id,stripe_customer_id")
      .not("stripe_customer_id", "is", null)
      .order("id")
      .limit(50);
    if (payload.team_id) teamQuery = teamQuery.eq("id", payload.team_id);
    if (payload.resume) teamQuery = teamQuery.gte("id", payload.resume.team_id);
    else if (payload.team_after)
      teamQuery = teamQuery.gt("id", payload.team_after);
    const { data: teams, error: teamError } = await teamQuery;
    if (teamError) throw teamError;
    let batches = 0;
    let scanned = 0;
    let recorded = 0;
    const reports: { team_id: string; errors: number; completed: boolean }[] =
      [];
    for (const team of teams) {
      const resume =
        payload.resume?.team_id === team.id ? payload.resume : undefined;
      let entitlement: Awaited<ReturnType<typeof resolveXEntitlements>> & {
        windowId?: number;
      };
      try {
        entitlement = dryRun
          ? await resolveXEntitlements(stripe, team.stripe_customer_id!, db)
          : await syncXEntitlements(
              db,
              stripe,
              team.id,
              team.stripe_customer_id!,
            );
      } catch (error) {
        // Inactive/ambiguous subscriptions and lookup failures must not abort
        // an all-teams pass or be interpreted as an uncapped entitlement.
        logger.error("Skipping team with unverifiable active X entitlement", {
          teamId: team.id,
          error,
        });
        reports.push({ team_id: team.id, errors: 1, completed: false });
        continue;
      }
      if (
        resume &&
        (resume.start !== entitlement.start || resume.end !== entitlement.end)
      ) {
        throw new Error(
          "Billing period changed since checkpoint; restart this team's current-period backfill",
        );
      }
      const cutoff = resume?.cutoff ?? new Date().toISOString();
      let cursor = resume?.result_after ?? "";
      let errors = resume?.errors ?? 0;
      while (true) {
        const { data: results, error } = await db
          .from("social_post_results")
          .select(
            "id,post_id,provider_connection_id,provider_post_id,created_at,social_posts!inner(caption,projects!inner(team_id,is_system),social_post_configurations(caption,provider,provider_connection_id)),social_provider_connections!inner(provider,social_provider_metadata)",
          )
          .eq("success", true)
          .eq("social_posts.projects.team_id", team.id)
          .eq("social_posts.projects.is_system", true)
          .eq("social_provider_connections.provider", "x")
          .gte("created_at", entitlement.start)
          .lt("created_at", entitlement.end)
          .lte("created_at", cutoff)
          .gt("id", cursor)
          .order("id")
          .limit(size);
        if (error) throw error;
        for (const result of results) {
          scanned++;
          try {
            if (
              !result.provider_post_id ||
              !result.social_posts ||
              !result.social_provider_connections
            ) {
              throw new Error(
                "Missing post/account/provider publication identity",
              );
            }
            const caption = reconstructXCaption(
              result.social_posts.caption,
              result.provider_connection_id,
              result.social_posts.social_post_configurations,
            );
            const metadata = result.social_provider_connections
              .social_provider_metadata as {
              has_platform_premium?: boolean;
            } | null;
            if (metadata === null)
              throw new Error(
                "Missing account metadata for historical X trimming",
              );
            const { text, hasLink } = classifyXContent(
              caption,
              !!metadata.has_platform_premium,
            );
            if (!dryRun && entitlement.windowId !== undefined) {
              const { data, error } = await db.rpc(
                "record_historical_quickstart_x_publication",
                {
                  p_window_id: entitlement.windowId,
                  p_post_id: result.post_id,
                  p_account_id: result.provider_connection_id,
                  p_provider_post_id: result.provider_post_id,
                  p_has_link: hasLink,
                  p_final_text: text,
                },
              );
              if (error) throw error;
              if (data) recorded++;
            }
          } catch (error) {
            errors++;
            logger.error("Unreconstructable historical X publication", {
              resultId: result.id,
              teamId: team.id,
              error,
            });
          }
        }
        batches++;
        if (results.length < size) break;
        cursor = results[results.length - 1].id;
        if (batches >= maxBatches) {
          return {
            dryRun,
            scanned,
            recorded,
            reports,
            limitations,
            resume: {
              team_id: team.id,
              result_after: cursor,
              start: entitlement.start,
              end: entitlement.end,
              cutoff,
              errors,
            } satisfies XBackfillCheckpoint,
            team_after: null,
          };
        }
      }
      // Initialization is an explicit operator acknowledgement, never implicit
      // from a dry-run or a partial/errored historical reconstruction.
      if (
        !dryRun &&
        errors === 0 &&
        payload.accept_caption_reconstruction &&
        entitlement.windowId !== undefined
      ) {
        const { error } = await db
          .from("quickstart_x_usage_windows")
          .update({ backfilled_at: new Date().toISOString() })
          .eq("id", entitlement.windowId);
        if (error) throw error;
      }
      reports.push({ team_id: team.id, errors, completed: true });
      if (batches >= maxBatches)
        return {
          dryRun,
          scanned,
          recorded,
          reports,
          limitations,
          resume: null,
          team_after: team.id,
        };
    }
    return {
      dryRun,
      scanned,
      recorded,
      reports,
      limitations,
      resume: null,
      team_after: teams.length === 50 ? teams[teams.length - 1].id : null,
    };
  },
});
