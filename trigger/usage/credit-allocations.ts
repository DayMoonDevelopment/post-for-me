import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../supabase.types";
import type { PostResult } from "../posting/post.types";
import { logger } from "@trigger.dev/sdk";
import { CreditAdmissionError } from "./credit-admission-error";

type Admission = {
  status: string;
  id?: number;
  result?: PostResult;
  cap?: number;
  reset_at?: string;
};
export type CreditHold = {
  transition: (
    state: "consumed" | "released",
    result?: PostResult,
    resultId?: string,
  ) => Promise<void>;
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
    triggerAttempt?: { runId: string; number: number };
  },
  hasLink = false,
  contentType: "image" | "video" | "text" = "text",
  ensurePeriod?: () => Promise<void>,
): Promise<CreditAdmission | null> {
  const enforce =
    scope.quickstartX &&
    process.env.QUICKSTART_X_ENFORCEMENT_ENABLED === "true";
  const enforceGeneral =
    process.env.SOCIAL_CREDIT_POLICY_ENFORCEMENT_ENABLED === "true";
  let admission: Admission;
  try {
    const reserve = async () => {
      const { data, error } = await db
        .rpc("reserve_team_credit", {
          p_team_id: scope.teamId,
          p_post_id: scope.postId,
          p_account_id: scope.accountId,
          p_slot: scope.slot,
          p_has_link: hasLink,
          p_content_type: contentType,
          p_enforce: enforce,
          p_enforce_general: enforceGeneral,
          p_trigger_run_id: scope.triggerAttempt?.runId,
          p_trigger_attempt: scope.triggerAttempt?.number,
        })
        .abortSignal(AbortSignal.timeout(2000));
      if (error || !data) throw error ?? new Error("Missing credit admission");
      return data as unknown as Admission;
    };
    admission = await reserve();
    if (admission.status === "quota_unavailable" && ensurePeriod) {
      await ensurePeriod();
      admission = await reserve();
    }
  } catch (error) {
    logger.warn("Credit reservation failed", { ...scope, error });
    if (enforce || enforceGeneral)
      throw new CreditAdmissionError({ code: "quota_unavailable" });
    return null;
  }
  if (admission.status === "consumed" && admission.result)
    return { replay: admission.result };
  if (admission.status !== "admitted" || !admission.id) {
    if (
      enforce ||
      enforceGeneral ||
      admission.status === "publication_pending_reconciliation"
    ) {
      throw new CreditAdmissionError({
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
    async transition(state, result, resultId) {
      const { error } = await db
        .rpc("transition_team_credit", {
          p_id: admission.id!,
          p_status: state,
          p_provider_post_id: result?.provider_post_id,
          p_post_result_id: resultId,
        })
        .abortSignal(AbortSignal.timeout(2000));
      if (error) {
        logger.warn("Credit transition failed", { ...scope, state, error });
        throw error;
      }
    },
  };
}

export async function transitionCreditBestEffort(
  reservation: CreditHold | null,
  state: "consumed" | "released",
  result?: PostResult,
  resultId?: string,
) {
  try {
    await reservation?.transition(state, result, resultId);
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
