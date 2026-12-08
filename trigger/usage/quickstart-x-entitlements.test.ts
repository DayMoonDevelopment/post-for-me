import { describe, expect, it } from "bun:test";
import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../supabase.types";
import {
  resolveXEntitlements,
  syncXEntitlements,
} from "./quickstart-x-entitlements";
import { resolveProductLimits } from "./product-limits";
import { classifyXContent } from "../posting/platforms/twitter-post-client";
import { reconstructXCaption } from "./backfill-quickstart-x-usage";

const plan = {
  id: "lm_custom",
  code: "custom",
  post_limit: 1234,
  credits: 1234,
  x_credits: 17,
  x_link_credits: 2,
  x_post_limit: 17,
  x_link_post_limit: 2,
};
function database(row = plan, error: Error | null = null) {
  return {
    from: (table: string) => {
      expect(table).toBe("limits");
      return {
        select: () => ({
          eq: (column: string, value: string) => {
            expect(column).toBe("code");
            expect(value).toBe("custom");
            return { single: async () => ({ data: row, error }) };
          },
        }),
      };
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      expect(name).toBe("sync_quickstart_x_window_from_limit");
      expect(args.p_limit_id).toBe("lm_custom");
      expect(args.p_total_limit).toBeUndefined();
      return { data: 1, error: null };
    },
  } as unknown as SupabaseClient<Database>;
}

describe("product limit codes", () => {
  it("reads all numeric allowances from the catalog, ignoring old metadata", async () => {
    expect(
      await resolveProductLimits(database(), {
        limit_code: "custom",
        social_post_limit: "99999",
      }),
    ).toEqual(plan);
  });
  it.each([{}, { limit_code: "" }, { limit_code: " custom" }] as Record<
    string,
    string
  >[])("rejects missing/invalid codes", async (metadata) => {
    await expect(resolveProductLimits(database(), metadata)).rejects.toThrow(
      "limit_code",
    );
  });
  it("propagates lookup failures instead of silently granting unlimited usage", async () => {
    await expect(
      resolveProductLimits(database(plan, new Error("unknown code")), {
        limit_code: "custom",
      }),
    ).rejects.toThrow("unknown code");
  });
});

describe("final X content classification", () => {
  it.each([
    "https://example.com/path",
    "example.com",
    "one https://example.com two https://example.org",
  ])("recognizes URLs: %s", (caption) => {
    expect(classifyXContent(caption, false).hasLink).toBe(true);
  });
  it("does not count quote/media IDs or links trimmed out of the final text", () => {
    expect(classifyXContent("", false)).toEqual({
      text: " ",
      hasLink: false,
      trimmed: false,
    });
    expect(
      classifyXContent("a".repeat(280) + " https://example.com", false).hasLink,
    ).toBe(false);
    expect(
      classifyXContent("a".repeat(280) + " https://example.com", true).hasLink,
    ).toBe(true);
  });
  it("reconstructs the same account/platform override precedence as live processing", () => {
    const configs = [
      { provider: "x", provider_connection_id: null, caption: "example.com" },
      {
        provider: null,
        provider_connection_id: "account",
        caption: "plain account text",
      },
    ];
    expect(
      classifyXContent(reconstructXCaption("base", "account", configs), false)
        .hasLink,
    ).toBe(false);
    expect(
      classifyXContent(reconstructXCaption("base", "other", configs), false)
        .hasLink,
    ).toBe(true);
    expect(
      reconstructXCaption("base", "account", [{ ...configs[1], caption: "" }]),
    ).toBe("base");
  });
});

describe("authoritative billing lookup", () => {
  const now = Math.floor(Date.now() / 1000);
  function stripe(metadata: Record<string, string>, failure?: string) {
    const subscription = {
      id: "sub",
      status: "active",
      items: {
        data: [
          {
            price: { product: "custom-product" },
            current_period_start: now - 60,
            current_period_end: now + 60,
          },
        ],
      },
    };
    return {
      subscriptions: {
        list: async () => {
          if (failure === "lookup") throw new Error("unavailable");
          return { data: [subscription], has_more: false };
        },
        retrieve: async () => subscription,
      },
      products: { retrieve: async () => ({ id: "custom-product", metadata }) },
    } as unknown as Stripe;
  }
  it("allows an explicitly uncapped catalog record, without a tier/price lookup", async () => {
    expect(
      await resolveXEntitlements(
        stripe({ limit_code: "custom" }),
        "customer",
        database({
          ...plan,
          x_post_limit: null,
          x_link_post_limit: null,
        } as unknown as typeof plan),
      ),
    ).toMatchObject({
      total: null,
      links: null,
    });
    expect(
      await resolveXEntitlements(
        stripe({
          limit_code: "custom",
        }),
        "customer",
        database(),
      ),
    ).toMatchObject({ total: 17, links: 2 });
  });
  it("does not convert lookup failures or malformed product metadata to uncapped", async () => {
    await expect(
      resolveXEntitlements(stripe({}, "lookup"), "customer", database()),
    ).rejects.toThrow("unavailable");
    await expect(
      resolveXEntitlements(
        stripe({ quickstart_x_post_limit: "10" }),
        "customer",
        database(),
      ),
    ).rejects.toThrow("limit_code");
  });
  it("synchronizes by catalog ID rather than passing client-supplied numbers", async () => {
    expect(
      await syncXEntitlements(
        database(),
        stripe({ limit_code: "custom" }),
        "team",
        "customer",
      ),
    ).toMatchObject({ windowId: 1, limitId: "lm_custom" });
  });
});
