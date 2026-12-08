import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "@trigger.dev/sdk";
import type { PostResult } from "../posting/post.types";
import type { Database } from "../supabase.types";

const SHADOW_RPC_TIMEOUT_MS = 2_000;

export async function reserveShadowCredit(
  db: SupabaseClient<Database>,
  scope: { teamId: string; postId: string; accountId: string; slot: string },
  hasLink = false,
) {
  if (process.env.TEAM_CREDIT_SHADOW_ENABLED !== "true") return null;
  const owner = crypto.randomUUID();
  try {
    const { data, error } = await db
      .rpc("reserve_team_credit", {
        p_team_id: scope.teamId,
        p_post_id: scope.postId,
        p_account_id: scope.accountId,
        p_slot: scope.slot,
        p_has_link: hasLink,
        p_owner: owner,
      })
      .abortSignal(AbortSignal.timeout(SHADOW_RPC_TIMEOUT_MS));
    if (error) throw error;
    if (data === null) return null;
    return {
      async transition(state: string, result?: PostResult) {
        try {
          const { error } = await db
            .rpc("transition_team_credit", {
              p_id: data,
              p_owner: owner,
              p_status: state,
              p_provider_post_id: result?.provider_post_id,
            })
            .abortSignal(AbortSignal.timeout(SHADOW_RPC_TIMEOUT_MS));
          if (error) throw error;
        } catch (error) {
          logger.warn("Shadow credit transition failed", {
            ...scope,
            state,
            allocationId: data,
            error,
          });
        }
      },
    };
  } catch (error) {
    logger.warn("Shadow credit reservation failed", { ...scope, error });
    return null;
  }
}
