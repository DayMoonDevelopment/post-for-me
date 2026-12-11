import { describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";
import { syncTeamSocialCreditUsagePeriod } from "./team-social-credit-usage-period";
import { resolveProductLimits } from "./product-limits";

describe("vendored dashboard catalog contract", () => {
  const plan = {
    code: "test",
    version: "v1",
    credits: 1234,
    x_credits: 17,
    x_link_credits: 2,
  };
  function db(
    error: Error | null = null,
    status = "active",
    row: typeof plan | null = plan,
  ) {
    const single = vi.fn(async () => ({ data: row, error }));
    const builder = { single, eq: vi.fn(() => builder) };
    const from = vi.fn(() => ({ select: () => builder }));
    const rpc = vi.fn(async () => ({
      data: status,
      error: null,
    }));
    return {
      client: {
        from,
        rpc,
      } as unknown as SupabaseClient<Database>,
      eq: builder.eq,
      from,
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
    expect(eq).toHaveBeenCalledWith("version", "v1");
  });
  it("rejects an unknown version without falling back to v1", async () => {
    const { client, eq } = db(null, "active", null);
    await expect(
      resolveProductLimits(client, {
        limit_code: "test",
        limit_version_key: "v2",
      }),
    ).rejects.toThrow("test/v2");
    expect(eq).toHaveBeenCalledWith("version", "v2");
    expect(eq).not.toHaveBeenCalledWith("version", "v1");
  });
  it.each(["", " v2", "v2 "])(
    "rejects an invalid version %j",
    async (version) => {
      await expect(
        resolveProductLimits(db().client, {
          limit_code: "test",
          limit_version_key: version,
        }),
      ).rejects.toThrow("limit_version_key");
    },
  );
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
  it("passes the Stripe pair to the database without looking up a pin", async () => {
    const now = Math.floor(Date.now() / 1000);
    const subscription = {
      id: "sub",
      customer: "customer",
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
          metadata: { limit_code: "test", limit_version_key: "v2" },
        }),
      },
    } as unknown as Stripe;
    const { client, rpc, from } = db();
    expect(
      await syncTeamSocialCreditUsagePeriod(client, stripe, "team", "customer"),
    ).toMatchObject({ usagePeriod: { subscriptionId: "sub" }, applied: true });
    expect(rpc).toHaveBeenCalledWith(
      "sync_team_social_credit_usage_period",
      expect.objectContaining({
        p_credit_code: "test",
        p_credit_version: "v2",
        p_status: "active",
        p_stripe_subscription_id: "sub",
      }),
    );
    expect(from).not.toHaveBeenCalled();
  });

  it("uses the event subscription even when the customer has another subscription", async () => {
    const list = vi.fn(async () => ({
      data: [{ id: "sub_replacement", status: "active" }],
    }));
    const retrieve = vi.fn(async () => ({
      id: "sub_event",
      customer: "customer",
      status: "canceled",
    }));
    const stripe = { subscriptions: { list, retrieve } } as unknown as Stripe;
    const { client, rpc } = db(null, "inactive");
    await expect(
      syncTeamSocialCreditUsagePeriod(
        client,
        stripe,
        "team",
        "customer",
        "sub_event",
      ),
    ).resolves.toMatchObject({ usagePeriod: null });
    expect(retrieve).toHaveBeenCalledWith("sub_event", {
      expand: ["items.data.price.product"],
    });
    expect(list).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledWith(
      "sync_team_social_credit_usage_period",
      expect.objectContaining({
        p_status: "inactive",
        p_stripe_subscription_id: "sub_event",
      }),
    );
  });

  it("closes the active social credit usage period when the customer no longer has an active subscription", async () => {
    const stripe = {
      subscriptions: {
        list: async () => ({ data: [{ status: "canceled" }], has_more: false }),
      },
    } as unknown as Stripe;
    const { client, rpc } = db(null, "inactive");
    expect(
      await syncTeamSocialCreditUsagePeriod(client, stripe, "team", "customer"),
    ).toMatchObject({ usagePeriod: null });
    expect(rpc).toHaveBeenCalledWith("sync_team_social_credit_usage_period", {
      p_team_id: "team",
      p_status: "inactive",
      p_observed_at: expect.any(String),
    });
  });
});
