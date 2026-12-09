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
  const versionKey = metadata.limit_version_key ?? "v1";
  if (!code || code !== code.trim())
    throw new ProductLimitConfigurationError(
      "Missing or invalid product limit_code metadata",
    );
  if (!versionKey || versionKey !== versionKey.trim())
    throw new ProductLimitConfigurationError(
      "Invalid product limit_version_key metadata",
    );
  const { data, error } = await supabase
    .from("social_credit_policy")
    .select("*")
    .eq("code", code)
    .eq("version", versionKey)
    .single();
  if (error && error.code !== "PGRST116") throw error;
  if (!data)
    throw new ProductLimitConfigurationError(
      `Unknown credit catalog pair: ${code}/${versionKey}`,
    );
  return data;
}
