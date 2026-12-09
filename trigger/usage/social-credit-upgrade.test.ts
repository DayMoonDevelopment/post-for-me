import { expect, test } from "bun:test";
import { policyKey, selectPolicyUpgrade } from "./social-credit-upgrade";

const policy = (code: string, credits: number | null, next?: string) => ({
  code,
  version: "v1",
  credits,
  upgrade_to_code: next ?? null,
  upgrade_to_version: next ? "v1" : null,
});
const a = policy("a", 100, "b");
const b = policy("b", 250, "c");
const c = policy("c", 500, "d");
const d = policy("d", 1000);
const policies = (...rows: ReturnType<typeof policy>[]) =>
  new Map(rows.map((p) => [policyKey(p.code, p.version), p]));

test("keeps the scheduled tier when it covers usage and skips tiers when it doesn't", () => {
  const chain = policies(a, b, c, d);
  expect(selectPolicyUpgrade(a, chain, 100)).toBeUndefined();
  expect(
    selectPolicyUpgrade(a, chain, 250, policyKey("b", "v1")),
  ).toBeUndefined();
  expect(selectPolicyUpgrade(a, chain, 251, policyKey("b", "v1"))).toBe(c);
  expect(selectPolicyUpgrade(a, chain, 501, policyKey("b", "v1"))).toBe(d);
});

test("uses the highest reachable tier and never replaces it or an unrelated schedule", () => {
  const chain = policies(a, b, c, d, policy("e", 2000));
  expect(selectPolicyUpgrade(a, chain, 1500, policyKey("b", "v1"))).toBe(d);
  expect(
    selectPolicyUpgrade(a, chain, 1500, policyKey("d", "v1")),
  ).toBeUndefined();
  expect(
    selectPolicyUpgrade(a, chain, 1500, policyKey("e", "v1")),
  ).toBeUndefined();
});

test("handles unlimited targets and rejects invalid upgrade paths", () => {
  const unlimited = policy("d", null);
  const chain = policies(a, b, c, unlimited);
  expect(selectPolicyUpgrade(a, chain, 9999, policyKey("c", "v1"))).toBe(
    unlimited,
  );
  expect(
    selectPolicyUpgrade(a, chain, 9999, policyKey("d", "v1")),
  ).toBeUndefined();
  expect(() =>
    selectPolicyUpgrade(a, policies(a, b, c, policy("d", 1000, "a")), 101),
  ).toThrow("Invalid social credit upgrade path");
  expect(() => selectPolicyUpgrade(a, policies(a), 101)).toThrow(
    "Invalid social credit upgrade path",
  );
});
