// Vendored contract from trigger/usage/product-limits.ts.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";

export class ProductLimitConfigurationError extends Error {}

/** A configured but unknown code is an error, never an uncapped fallback. */
export async function resolveProductLimits(
  supabase: SupabaseClient<Database>,
  metadata: Record<string, string>,
) {
  const code = metadata.limit_code;
  if (!code || code !== code.trim())
    throw new ProductLimitConfigurationError(
      "Missing or invalid product limit_code metadata",
    );
  const { data, error } = await supabase
    .from("limits")
    .select("*")
    .eq("code", code)
    .single();
  if (error && error.code !== "PGRST116") throw error;
  if (!data)
    throw new ProductLimitConfigurationError(
      `Unknown product limit_code: ${code}`,
    );
  return data;
}
