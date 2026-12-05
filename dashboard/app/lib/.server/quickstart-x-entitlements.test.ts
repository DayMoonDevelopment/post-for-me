import { describe, expect, it } from "vitest";
import { parseXLimits } from "./quickstart-x-entitlements";

describe("vendored dashboard X entitlement metadata contract", () => {
  it.each([
    [420, 20],
    [1050, 50],
    [2100, 100],
    [3150, 150],
    [6300, 300],
    [12600, 600],
    [21000, 1000],
    [42000, 2000],
  ])("reads %i / %i", (total, links) => {
    expect(
      parseXLimits({
        quickstart_x_post_limit: String(total),
        quickstart_x_link_post_limit: String(links),
      }),
    ).toEqual({ total, links });
  });
  it("only absent pairs are uncapped, with legacy products required to stay uncapped", () => {
    expect(parseXLimits({}, true)).toEqual({ total: null, links: null });
    expect(() => parseXLimits({ quickstart_x_post_limit: "420" })).toThrow();
    expect(() =>
      parseXLimits(
        { quickstart_x_post_limit: "420", quickstart_x_link_post_limit: "20" },
        true,
      ),
    ).toThrow();
    expect(() =>
      parseXLimits({
        quickstart_x_post_limit: "10",
        quickstart_x_link_post_limit: "11",
      }),
    ).toThrow();
  });
});
