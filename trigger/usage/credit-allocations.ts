import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../supabase.types";
import type { PostResult } from "../posting/post.types";
import { logger } from "@trigger.dev/sdk";
import { XQuotaError } from "./x-quota-error";

type Admission = {
  status: string;
  id?: number;
  result?: PostResult;
  cap?: number;
  reset_at?: string;
};
export type CreditHold = {
  transition: (state: string, result?: PostResult) => Promise<void>;
};
type CreditAdmission = { replay: PostResult } | CreditHold;

export async function reserveTeamCredit(
  db: SupabaseClient<Database>,
  scope: {
    teamId: string;
    postId: string;
    accountId: string;
    slot: string;
    quickstartX: boolean;
  },
  hasLink = false,
  contentType: "image" | "video" | "text" = "text",
): Promise<CreditAdmission | null> {
  const enforce =
    scope.quickstartX &&
    process.env.QUICKSTART_X_ENFORCEMENT_ENABLED === "true";
  const owner = crypto.randomUUID();
  let admission: Admission;
  try {
    const { data, error } = await db
      .rpc("reserve_team_credit", {
        p_team_id: scope.teamId,
        p_post_id: scope.postId,
        p_account_id: scope.accountId,
        p_slot: scope.slot,
        p_has_link: hasLink,
        p_content_type: contentType,
        p_owner: owner,
        p_enforce: enforce,
      })
      .abortSignal(AbortSignal.timeout(2000));
    if (error || !data) throw error ?? new Error("Missing credit admission");
    admission = data as unknown as Admission;
  } catch (error) {
    logger.warn("Credit reservation failed", { ...scope, error });
    if (enforce) throw new XQuotaError({ code: "quota_unavailable" });
    return null;
  }
  if (scope.quickstartX && admission.status === "consumed" && admission.result)
    return { replay: admission.result };
  if (admission.status !== "admitted" || !admission.id) {
    if (
      enforce ||
      (scope.quickstartX &&
        admission.status === "publication_pending_reconciliation")
    ) {
      throw new XQuotaError({
        code: admission.status,
        cap: admission.cap,
        reset_at: admission.reset_at,
      });
    }
    if (admission.status === "quota_unavailable")
      logger.warn("Missing current credit window", scope);
    return null;
  }
  return {
    async transition(state, result) {
      const { error } = await db
        .rpc("transition_team_credit", {
          p_id: admission.id!,
          p_owner: owner,
          p_status: state,
          p_provider_post_id: result?.provider_post_id,
          p_result: result as unknown as Json,
        })
        .abortSignal(AbortSignal.timeout(2000));
      if (error) {
        logger.warn("Credit transition failed", { ...scope, state, error });
        if (state !== "submitting" || enforce) throw error;
      }
    },
  };
}

export async function transitionCreditBestEffort(
  reservation: CreditHold | null,
  state: string,
  result?: PostResult,
) {
  try {
    await reservation?.transition(state, result);
  } catch (error) {
    logger.warn("Credit transition failed", {
      state,
      postId: result?.post_id,
      error,
    });
  }
}

export async function linkCreditPostResultBestEffort(
  db: SupabaseClient<Database>,
  resultId: string,
) {
  try {
    const { error } = await db
      .rpc("link_team_credit_post_result", { p_result_id: resultId })
      .abortSignal(AbortSignal.timeout(2000));
    if (error) throw error;
  } catch (error) {
    logger.warn("Could not link credit allocation to post result", {
      resultId,
      error,
    });
  }
}
