import { describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";
import { syncXEntitlements } from "./quickstart-x-entitlements";
import { resolveProductLimits } from "./product-limits";

describe("vendored dashboard catalog contract", () => {
  const plan = {
    id: "lm_test",
    code: "test",
    post_limit: 1234,
    x_post_limit: 17,
    x_link_post_limit: 2,
  };
  function db(error: Error | null = null) {
    const single = vi.fn(async () => ({ data: plan, error }));
    const eq = vi.fn(() => ({ single }));
    const rpc = vi.fn(async () => ({ data: 7, error: null }));
    return {
      client: {
        from: () => ({ select: () => ({ eq }) }),
        rpc,
      } as unknown as SupabaseClient<Database>,
      eq,
      rpc,
    };
  }
  it("resolves codes, not numeric metadata", async () => {
    const { client, eq } = db();
    expect(
      await resolveProductLimits(client, {
        limit_code: "test",
        quickstart_x_post_limit: "999",
      }),
    ).toEqual(plan);
    expect(eq).toHaveBeenCalledWith("code", "test");
  });
  it.each([{}, { limit_code: "" }, { limit_code: " test" }] as Record<
    string,
    string
  >[])("rejects missing/invalid codes", async (metadata) => {
    await expect(resolveProductLimits(db().client, metadata)).rejects.toThrow(
      "limit_code",
    );
  });
  it("never turns unknown codes or database failures into unlimited usage", async () => {
    await expect(
      resolveProductLimits(db(new Error("unknown code")).client, {
        limit_code: "test",
      }),
    ).rejects.toThrow("unknown code");
  });
  it("syncs the catalog ID from current Stripe state", async () => {
    const now = Math.floor(Date.now() / 1000);
    const subscription = {
      id: "sub",
      status: "active",
      items: {
        data: [
          {
            price: { product: "custom" },
            current_period_start: now - 60,
            current_period_end: now + 60,
          },
        ],
      },
    };
    const stripe = {
      subscriptions: {
        list: async () => ({ data: [subscription], has_more: false }),
        retrieve: async () => subscription,
      },
      products: {
        retrieve: async () => ({
          id: "custom",
          metadata: { limit_code: "test" },
        }),
      },
    } as unknown as Stripe;
    const { client, rpc } = db();
    expect(
      await syncXEntitlements(client, stripe, "team", "customer"),
    ).toMatchObject({ windowId: 7, total: 17, links: 2 });
    expect(rpc).toHaveBeenCalledWith(
      "sync_quickstart_x_window_from_limit",
      expect.objectContaining({ p_limit_id: "lm_test" }),
    );
  });
});
