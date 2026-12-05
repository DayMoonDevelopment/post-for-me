import { describe, expect, it } from "bun:test";
import type Stripe from "stripe";
import {
  parseXLimits,
  resolveXEntitlements,
} from "./quickstart-x-entitlements";
import { classifyXContent } from "../posting/platforms/twitter-post-client";
import { reconstructXCaption } from "./backfill-quickstart-x-usage";

describe("Quickstart X metadata", () => {
  it.each([
    [420, 20],
    [1050, 50],
    [2100, 100],
    [3150, 150],
    [6300, 300],
    [12600, 600],
    [21000, 1000],
    [42000, 2000],
  ])("reads %i total / %i linked directly from metadata", (total, links) => {
    expect(
      parseXLimits({
        quickstart_x_post_limit: String(total),
        quickstart_x_link_post_limit: String(links),
      }),
    ).toEqual({ total, links });
  });
  it("only treats two absent keys as uncapped; legacy caps are a config error", () => {
    expect(parseXLimits({})).toEqual({ total: null, links: null });
    expect(parseXLimits({}, true)).toEqual({ total: null, links: null });
    expect(() =>
      parseXLimits(
        { quickstart_x_post_limit: "420", quickstart_x_link_post_limit: "20" },
        true,
      ),
    ).toThrow();
  });
  it.each([
    "",
    "-1",
    "1.5",
    "NaN",
    "Infinity",
    "1e3",
    " 20",
    "020",
    "2147483648",
  ])("rejects malformed metadata %s", (bad) => {
    expect(() =>
      parseXLimits({
        quickstart_x_post_limit: "420",
        quickstart_x_link_post_limit: bad,
      }),
    ).toThrow();
    expect(() =>
      parseXLimits({
        quickstart_x_post_limit: bad,
        quickstart_x_link_post_limit: "0",
      }),
    ).toThrow();
  });
  it("rejects partial metadata and links above total; permits zero", () => {
    expect(() => parseXLimits({ quickstart_x_post_limit: "420" })).toThrow();
    expect(() =>
      parseXLimits({ quickstart_x_link_post_limit: "20" }),
    ).toThrow();
    expect(() =>
      parseXLimits({
        quickstart_x_post_limit: "1",
        quickstart_x_link_post_limit: "2",
      }),
    ).toThrow();
    expect(
      parseXLimits({
        quickstart_x_post_limit: "0",
        quickstart_x_link_post_limit: "0",
      }),
    ).toEqual({ total: 0, links: 0 });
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
  it("allows custom products with both keys absent, without a tier/price lookup", async () => {
    expect(await resolveXEntitlements(stripe({}), "customer")).toMatchObject({
      total: null,
      links: null,
    });
    expect(
      await resolveXEntitlements(
        stripe({
          quickstart_x_post_limit: "17",
          quickstart_x_link_post_limit: "2",
        }),
        "customer",
      ),
    ).toMatchObject({ total: 17, links: 2 });
  });
  it("does not convert lookup failures or malformed product metadata to uncapped", async () => {
    await expect(
      resolveXEntitlements(stripe({}, "lookup"), "customer"),
    ).rejects.toThrow("unavailable");
    await expect(
      resolveXEntitlements(
        stripe({ quickstart_x_post_limit: "10" }),
        "customer",
      ),
    ).rejects.toThrow("Invalid");
  });
});
