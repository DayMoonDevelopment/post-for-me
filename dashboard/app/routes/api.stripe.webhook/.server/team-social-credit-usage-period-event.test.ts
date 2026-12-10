import { beforeEach, describe, expect, it, vi } from "vitest";

const { sync, updateKeys, track, legacySync, list, retrieve } = vi.hoisted(
  () => ({
    sync: vi.fn(),
    updateKeys: vi.fn(),
    track: vi.fn(),
    legacySync: vi.fn(),
    list: vi.fn(),
    retrieve: vi.fn(),
  }),
);
vi.mock("~/lib/.server/team-social-credit-usage-period", () => ({
  syncTeamSocialCreditUsagePeriod: sync,
}));
vi.mock("~/lib/.server/stripe", () => ({
  stripe: { subscriptions: { list, retrieve } },
}));
vi.mock("~/lib/.server/update-api-key-access.request", () => ({
  updateAPIKeyAccess: updateKeys,
}));
vi.mock("./subscription-lifecycle-tracking", () => ({
  trackSubscriptionLifecycle: track,
}));
vi.mock("./sync-usage-limit", () => ({
  syncTeamUsageLimitOnUpgrade: legacySync,
}));

import { handleSubscriptionEvent } from "./subscription-event";

const eq = vi.fn(() => ({
  maybeSingle: async () => ({ data: { id: "team_1" } }),
}));
const db = { from: () => ({ select: () => ({ eq }) }) } as never;
const event = (type: string, status: string) =>
  ({
    type,
    data: { object: { id: "sub_1", customer: "cus_1", status } },
  }) as Parameters<typeof handleSubscriptionEvent>[0];

beforeEach(() => {
  vi.clearAllMocks();
  sync.mockResolvedValue({ applied: true, usagePeriod: { status: "active" } });
  retrieve.mockResolvedValue({ status: "active" });
});

describe("team social credit usage period webhook", () => {
  it.each(["created", "updated", "deleted"])(
    "refreshes the event subscription on %s",
    async (kind) => {
      const input = event(`customer.subscription.${kind}`, "canceled");
      await handleSubscriptionEvent(input, db);
      expect(retrieve).toHaveBeenCalledWith("sub_1");
      expect(list).not.toHaveBeenCalled();
      expect(eq).toHaveBeenCalledWith("stripe_customer_id", "cus_1");
      expect(sync).toHaveBeenCalledWith(
        db,
        expect.anything(),
        "team_1",
        "cus_1",
        "sub_1",
      );
      expect(updateKeys).toHaveBeenCalledWith(
        { stripeCustomerId: "cus_1", enabled: true },
        db,
        { retryOnError: true },
      );
      expect(track).toHaveBeenCalledWith(input, db);
      if (kind === "updated") {
        expect(legacySync).toHaveBeenCalledTimes(1);
        expect(legacySync).toHaveBeenCalledWith(input.data.object, db);
      } else {
        expect(legacySync).not.toHaveBeenCalled();
      }
    },
  );

  it("enables keys for a trialing event subscription", async () => {
    retrieve.mockResolvedValue({ status: "trialing" });
    await handleSubscriptionEvent(
      event("customer.subscription.updated", "trialing"),
      db,
    );
    expect(updateKeys).toHaveBeenCalledTimes(1);
    expect(updateKeys).toHaveBeenCalledWith(
      { stripeCustomerId: "cus_1", enabled: true },
      db,
      { retryOnError: true },
    );
  });

  it("propagates a Stripe status lookup failure without toggling keys", async () => {
    retrieve.mockRejectedValueOnce(new Error("Stripe unavailable"));
    await expect(
      handleSubscriptionEvent(
        event("customer.subscription.updated", "active"),
        db,
      ),
    ).rejects.toThrow("Stripe unavailable");
    expect(updateKeys).not.toHaveBeenCalled();
  });

  it("disables keys when the event subscription is inactive, even with another active subscription", async () => {
    retrieve.mockResolvedValue({ status: "canceled" });
    list.mockResolvedValue({
      data: [{ id: "sub_replacement", status: "active" }],
    });
    sync.mockResolvedValueOnce({ applied: true, usagePeriod: null });
    await handleSubscriptionEvent(
      event("customer.subscription.updated", "active"),
      db,
    );
    expect(updateKeys).toHaveBeenCalledWith(
      { stripeCustomerId: "cus_1", enabled: false },
      db,
      { retryOnError: true },
    );
    expect(list).not.toHaveBeenCalled();
  });

  it("still reconciles key access when the social credit usage period write is stale", async () => {
    sync.mockResolvedValueOnce({ applied: false, usagePeriod: null });
    await handleSubscriptionEvent(
      event("customer.subscription.deleted", "canceled"),
      db,
    );
    expect(updateKeys).toHaveBeenCalledWith(
      { stripeCustomerId: "cus_1", enabled: true },
      db,
      { retryOnError: true },
    );
  });

  it("propagates social credit usage period sync errors for webhook retry", async () => {
    sync.mockRejectedValueOnce(new Error("Billing unavailable"));
    await expect(
      handleSubscriptionEvent(
        event("customer.subscription.updated", "active"),
        db,
      ),
    ).rejects.toThrow("Billing unavailable");
    expect(updateKeys).toHaveBeenCalledWith(
      { stripeCustomerId: "cus_1", enabled: true },
      db,
      { retryOnError: true },
    );
  });

  it("still disables keys and runs legacy updates when credits fail", async () => {
    retrieve.mockResolvedValue({ status: "canceled" });
    sync.mockRejectedValueOnce(new Error("Credit DB unavailable"));
    const input = event("customer.subscription.updated", "active");
    await expect(handleSubscriptionEvent(input, db)).rejects.toThrow(
      "Credit DB unavailable",
    );
    expect(updateKeys).toHaveBeenCalledWith(
      { stripeCustomerId: "cus_1", enabled: false },
      db,
      { retryOnError: true },
    );
    expect(legacySync).toHaveBeenCalledWith(input.data.object, db);
  });

  it("keeps legacy usage sync best-effort without skipping key access", async () => {
    const error = new Error("Legacy usage unavailable");
    legacySync.mockRejectedValueOnce(error);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(
        handleSubscriptionEvent(
          event("customer.subscription.updated", "active"),
          db,
        ),
      ).resolves.toBeUndefined();
      expect(updateKeys).toHaveBeenCalledTimes(1);
      expect(updateKeys).toHaveBeenCalledWith(
        { stripeCustomerId: "cus_1", enabled: true },
        db,
        { retryOnError: true },
      );
      expect(log).toHaveBeenCalledWith(
        "Failed to sync team usage limit on upgrade:",
        error,
      );
    } finally {
      log.mockRestore();
    }
  });

  it("retries Unkey even after a social credit usage period write already succeeded", async () => {
    const input = event("customer.subscription.created", "active");
    updateKeys.mockRejectedValueOnce(new Error("Unkey unavailable"));
    await expect(handleSubscriptionEvent(input, db)).rejects.toThrow(
      "Unkey unavailable",
    );
    sync.mockResolvedValueOnce({ applied: false });
    await expect(handleSubscriptionEvent(input, db)).resolves.toBeUndefined();
    expect(updateKeys).toHaveBeenCalledTimes(2);
  });
});
