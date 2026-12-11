export const STRIPE_SECRET_KEY = process.env?.STRIPE_SECRET_KEY || "";
export const STRIPE_WEBHOOK_SECRET = process.env?.STRIPE_WEBHOOK_SECRET || "";
export const STRIPE_API_PRODUCT_ID = process.env?.STRIPE_API_PRODUCT_ID || "";
export const STRIPE_CREDS_ADDON_PRODUCT_ID =
  process.env?.STRIPE_CREDS_ADDON_PRODUCT_ID || "";
export const STRIPE_METER_EVENT_ID = process.env?.STRIPE_METER_EVENT_ID || "";
export const STRIPE_CANCELLED_STATUSES = ["canceled", "unpaid"];

// New pricing model product IDs
export const STRIPE_PRICING_TIER_1K_PRODUCT_ID =
  process.env?.STRIPE_PRICING_TIER_1K_PRODUCT_ID || "";
export const STRIPE_PRICING_TIER_2_5K_PRODUCT_ID =
  process.env?.STRIPE_PRICING_TIER_2_5K_PRODUCT_ID || "";
export const STRIPE_PRICING_TIER_5K_PRODUCT_ID =
  process.env?.STRIPE_PRICING_TIER_5K_PRODUCT_ID || "";
export const STRIPE_PRICING_TIER_10K_PRODUCT_ID =
  process.env?.STRIPE_PRICING_TIER_10K_PRODUCT_ID || "";
export const STRIPE_PRICING_TIER_20K_PRODUCT_ID =
  process.env?.STRIPE_PRICING_TIER_20K_PRODUCT_ID || "";
export const STRIPE_PRICING_TIER_40K_PRODUCT_ID =
  process.env?.STRIPE_PRICING_TIER_40K_PRODUCT_ID || "";
export const STRIPE_PRICING_TIER_100K_PRODUCT_ID =
  process.env?.STRIPE_PRICING_TIER_100K_PRODUCT_ID || "";
export const STRIPE_PRICING_TIER_200K_PRODUCT_ID =
  process.env?.STRIPE_PRICING_TIER_200K_PRODUCT_ID || "";
export const STRIPE_PRICING_TIER_ENTERPRISE_300K_PRODUCT_ID =
  process.env?.STRIPE_PRICING_TIER_ENTERPRISE_300K_PRODUCT_ID || "";

// Array of all new pricing tier product IDs for easy checking
export const NEW_PRICING_TIER_PRODUCT_IDS = [
  STRIPE_PRICING_TIER_1K_PRODUCT_ID,
  STRIPE_PRICING_TIER_2_5K_PRODUCT_ID,
  STRIPE_PRICING_TIER_5K_PRODUCT_ID,
  STRIPE_PRICING_TIER_10K_PRODUCT_ID,
  STRIPE_PRICING_TIER_20K_PRODUCT_ID,
  STRIPE_PRICING_TIER_40K_PRODUCT_ID,
  STRIPE_PRICING_TIER_100K_PRODUCT_ID,
  STRIPE_PRICING_TIER_200K_PRODUCT_ID,
  STRIPE_PRICING_TIER_ENTERPRISE_300K_PRODUCT_ID,
].filter(Boolean); // Filter out empty strings

// Self-serve pricing tier configuration. Enterprise plans must stay out of
// checkout and automatic upgrades.
// Keep product/name/price configuration in sync with Trigger. Post allowances
// are resolved separately through the product's credit code/version metadata.
export const PRICING_PRODUCTS = [
  {
    productId: STRIPE_PRICING_TIER_1K_PRODUCT_ID,
    limitCode: "pro-1k",
    posts: 1000,
    name: "Pro",
    price: 10,
  },
  {
    productId: STRIPE_PRICING_TIER_2_5K_PRODUCT_ID,
    limitCode: "pro-2-5k",
    posts: 2500,
    name: "Pro",
    price: 25,
  },
  {
    productId: STRIPE_PRICING_TIER_5K_PRODUCT_ID,
    limitCode: "pro-5k",
    posts: 5000,
    name: "Pro",
    price: 50,
  },
  {
    productId: STRIPE_PRICING_TIER_10K_PRODUCT_ID,
    limitCode: "pro-10k",
    posts: 10000,
    name: "Pro",
    price: 75,
  },
  {
    productId: STRIPE_PRICING_TIER_20K_PRODUCT_ID,
    limitCode: "pro-20k",
    posts: 20000,
    name: "Pro",
    price: 150,
  },
  {
    productId: STRIPE_PRICING_TIER_40K_PRODUCT_ID,
    limitCode: "pro-40k",
    posts: 40000,
    name: "Pro",
    price: 300,
  },
  {
    productId: STRIPE_PRICING_TIER_100K_PRODUCT_ID,
    limitCode: "pro-100k",
    posts: 100000,
    name: "Pro",
    price: 500,
  },
  {
    productId: STRIPE_PRICING_TIER_200K_PRODUCT_ID,
    limitCode: "pro-200k",
    posts: 200000,
    name: "Pro",
    price: 1000,
  },
].filter((tier) => tier.productId); // Filter out tiers without product IDs

// Dashboard-only recognition for manually managed plans. Do not add these to
// PRICING_PRODUCTS or the trigger sibling's pricing configuration.
export const ENTERPRISE_PRODUCTS = [
  {
    productId: STRIPE_PRICING_TIER_ENTERPRISE_300K_PRODUCT_ID,
    limitCode: "enterprise-300k",
    posts: 300000,
    name: "Enterprise",
    price: 1500,
  },
].filter((tier) => tier.productId);

if (!STRIPE_SECRET_KEY || STRIPE_SECRET_KEY.trim() === "") {
  throw new Error("STRIPE_SECRET_KEY is not defined");
}

if (!STRIPE_API_PRODUCT_ID || STRIPE_API_PRODUCT_ID.trim() === "") {
  throw new Error("STRIPE_API_PRODUCT_ID is not defined");
}

// we only need to validate the webhook key in production
const webhookKeyInvalid =
  !STRIPE_WEBHOOK_SECRET || STRIPE_WEBHOOK_SECRET.trim() === "";
if (process.env.mode === "production" && webhookKeyInvalid) {
  throw new Error("STRIPE_WEBHOOK_SECRET is not defined");
}
