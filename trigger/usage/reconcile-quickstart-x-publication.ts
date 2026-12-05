import { createClient } from "@supabase/supabase-js";
import { logger, task } from "@trigger.dev/sdk";
import type { Database } from "../supabase.types";
import type { PostResult } from "../posting/post.types";

/** Operator-only reconciliation after inspecting X/provider evidence. There is
 * deliberately no timeout-based expiry or automatic retry of uncertain tweets. */
export const reconcileQuickstartXPublication = task({
  id: "reconcile-quickstart-x-publication",
  retry: { maxAttempts: 1 },
  run: async (payload: {
    operation_id: number;
    outcome: "published" | "not_published";
    provider_post_id?: string;
    evidence: string;
  }) => {
    if (
      !payload.evidence?.trim() ||
      !["published", "not_published"].includes(payload.outcome)
    ) {
      throw new Error("Explicit provider evidence and outcome are required");
    }
    if (payload.outcome === "published" && !payload.provider_post_id)
      throw new Error("X post ID required");
    const db = createClient<Database>(
      process.env.SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
    );
    const { data: operation, error } = await db
      .from("quickstart_x_publications")
      .select("*")
      .eq("id", payload.operation_id)
      .single();
    if (error) throw error;
    if (
      !operation.owner ||
      !["reserved", "submitting", "ambiguous"].includes(operation.state)
    ) {
      throw new Error("Only held live operations can be reconciled");
    }
    const result: PostResult = {
      post_id: operation.post_id,
      provider_connection_id: operation.account_id,
      success: payload.outcome === "published",
      provider_post_id: payload.provider_post_id,
      provider_post_url: payload.provider_post_id
        ? `https://twitter.com/user/status/${payload.provider_post_id}`
        : undefined,
      details: { reconciliation_evidence: payload.evidence },
    };
    // Reserved means no recorded submission. For an operator-confirmed success,
    // advance through submitting first; the owner and final transition are checked.
    if (operation.state === "reserved" && payload.outcome === "published") {
      const { error } = await db.rpc("transition_quickstart_x_publication", {
        p_id: operation.id,
        p_owner: operation.owner,
        p_state: "submitting",
      });
      if (error) throw error;
    }
    const { error: transitionError } = await db.rpc(
      "transition_quickstart_x_publication",
      {
        p_id: operation.id,
        p_owner: operation.owner,
        p_state: payload.outcome === "published" ? "consumed" : "released",
        p_provider_post_id: payload.provider_post_id,
        p_result: { ...result },
      },
    );
    if (transitionError) throw transitionError;
    logger.info("Operator reconciled X publication", {
      operationId: operation.id,
      outcome: payload.outcome,
      evidence: payload.evidence,
    });
    return result;
  },
});
