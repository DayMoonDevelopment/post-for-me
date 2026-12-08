import { createClient } from "@supabase/supabase-js";
import type { Database } from "../app/lib/.server/database.types";
import { stripe } from "../app/lib/.server/stripe";
import {
  ENTERPRISE_PRODUCTS,
  PRICING_PRODUCTS,
  STRIPE_API_PRODUCT_ID,
  STRIPE_CREDS_ADDON_PRODUCT_ID,
} from "../app/lib/.server/stripe.constants";

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required");
}

const products = [
  { productId: STRIPE_API_PRODUCT_ID, limitCode: "legacy" },
  ...PRICING_PRODUCTS,
  ...ENTERPRISE_PRODUCTS,
];
const db = createClient<Database>(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
const { data: limits, error } = await db
  .from("limits")
  .select("code")
  .in(
    "code",
    products.map(({ limitCode }) => limitCode),
  );
if (error) throw error;
const catalogCodes = new Set(limits.map(({ code }) => code));

const results = await Promise.all(
  products.map(async ({ productId, limitCode }) => {
    const problems: string[] = [];
    if (
      products.filter((product) => product.productId === productId).length >
        1 ||
      productId === STRIPE_CREDS_ADDON_PRODUCT_ID
    ) {
      problems.push("Product ID is assigned to multiple billing roles");
    }
    if (!catalogCodes.has(limitCode))
      problems.push("Expected code missing from limits");

    let actual: string | null = null;
    try {
      const product = await stripe.products.retrieve(productId);
      if (product.deleted) problems.push("Stripe product was deleted");
      else {
        actual = product.metadata.limit_code ?? null;
        if (actual !== limitCode)
          problems.push("Incorrect Stripe product limit_code");
      }
    } catch (error) {
      problems.push(
        error instanceof Error ? error.message : "Stripe product lookup failed",
      );
    }
    return {
      productId,
      expected: limitCode,
      actual,
      problems: problems.join("; "),
    };
  }),
);

console.table(results);
process.exitCode = results.some(({ problems }) => problems) ? 1 : 0;
