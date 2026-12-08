import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../supabase.types";
import type { PostResult } from "../posting/post.types";
import type Stripe from "stripe";
import { syncXEntitlements } from "./quickstart-x-entitlements";

type Admission = {
  status: string;
  id?: number;
  result?: PostResult;
  cap?: number;
  reset_at?: string;
};
export type XReservation =
  | { replay: PostResult }
  | {
      transition: (state: string, result?: PostResult) => Promise<void>;
    };

export class XQuotaError extends Error {
  constructor(
    public details: { code: string; cap?: number; reset_at?: string },
  ) {
    super(
      details.code === "quota_total"
        ? `Quickstart X total limit (${details.cap}) reached; resets ${details.reset_at}`
        : details.code === "quota_link"
          ? `Quickstart X linked-post limit (${details.cap}) reached; resets ${details.reset_at}`
          : "Quickstart X publication pending reconciliation or quota state unavailable",
    );
  }
}

export async function reserveXPublication(
  supabase: SupabaseClient<Database>,
  stripe: Stripe,
  scope: { teamId: string; stripeCustomerId: string; isSystemProject: boolean },
  postId: string,
  accountId: string,
  text: string,
  hasLink: boolean,
): Promise<XReservation | null> {
  if (!scope.isSystemProject) return null;
  await syncXEntitlements(
    supabase,
    stripe,
    scope.teamId,
    scope.stripeCustomerId,
  );
  // The legacy RPC independently validates post/account scope.
  const owner = crypto.randomUUID();
  const { data, error: reserveError } = await supabase.rpc(
    "reserve_quickstart_x_publication",
    {
      p_post_id: postId,
      p_account_id: accountId,
      p_owner: owner,
      p_final_text: text,
      p_has_link: hasLink,
      p_enforce: process.env.QUICKSTART_X_ENFORCEMENT_ENABLED === "true",
    },
  );
  if (reserveError) throw reserveError;
  const admission = data as unknown as Admission;
  if (admission.status === "bypass") return null;
  if (admission.status === "consumed" && admission.result)
    return { replay: admission.result };
  if (admission.status !== "admitted" || !admission.id) {
    throw new XQuotaError({
      code: admission.status,
      cap: admission.cap,
      reset_at: admission.reset_at,
    });
  }
  const transition = async (state: string, result?: PostResult) => {
    const { error } = await supabase.rpc(
      "transition_quickstart_x_publication",
      {
        p_id: admission.id!,
        p_owner: owner,
        p_state: state,
        p_provider_post_id: result?.provider_post_id,
        p_result: result as unknown as Json,
      },
    );
    if (error) throw error;
  };
  return { transition };
}
