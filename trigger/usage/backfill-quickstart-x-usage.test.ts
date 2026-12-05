import { expect, test } from "bun:test";

// Isolated module mocks keep Trigger/Stripe fakes from leaking into other tests.
const harness = String.raw`
import { expect, mock } from "bun:test";
const seen = new Set(); const writes = []; const queries = [];
const entitlement = { start: "2026-12-01T00:00:00Z", end: "2099-01-01T00:00:00Z", total: 420, links: 20, windowId: 1 };
let fail = false; let syncs = 0;
const row = (id, provider) => ({ id, post_id: "post", provider_connection_id: "account", provider_post_id: provider,
  social_posts: { caption: "base caption", projects: { team_id: "team", is_system: true }, social_post_configurations: [{ provider: "x", caption: "example.com" }] },
  social_provider_connections: { provider: "x", social_provider_metadata: {} } });
const rows = [row("r1", "tweet-1"), row("r2", "tweet-1"), row("r3", "tweet-2")];
const db = { from(table) {
  let after = ""; let limit = 50; let update;
  const q = { select() { return q; }, not() { return q; }, order() { return q; },
    limit(n) { limit = n; return q; }, gt(key, value) { if (key === "id") after = value; return q; },
    gte(key, value) { queries.push([key,value]); return q; }, lt(key,value) { queries.push([key,value]); return q; },
    lte() { return q; }, eq(key,value) { queries.push([key,value]); return q; },
    update(value) { update = value; return q; },
    then(resolve) {
      if (update) { writes.push(update); return resolve({ error: null }); }
      if (table === "teams") return resolve({ data: [{ id: "team", stripe_customer_id: "customer" }] });
      const data = (fail ? [row("r1", null)] : rows).filter(r => r.id > after).slice(0, limit);
      return resolve({ data, error: null });
    } };
  return q;
}, async rpc(name, args) {
  expect(name).toBe("record_historical_quickstart_x_publication");
  expect(args.p_has_link).toBe(true); expect(args.p_final_text).toBe("example.com");
  const key = args.p_account_id + ":" + args.p_provider_post_id;
  const fresh = !seen.has(key); seen.add(key); return { data: fresh, error: null };
}};
mock.module("@supabase/supabase-js", () => ({ createClient: () => db }));
mock.module("@trigger.dev/sdk", () => ({ task: x => x, logger: { warn() {}, error() {} } }));
mock.module("stripe", () => ({ default: class {} }));
mock.module("./quickstart-x-entitlements", () => ({ resolveXEntitlements: async () => entitlement,
  syncXEntitlements: async () => { syncs++; return entitlement; } }));
// The classifier is exercised against twitter-text in the companion content tests.
mock.module("../posting/platforms/twitter-post-client", () => ({ classifyXContent: text => ({ text, hasLink: text === "example.com" }) }));
const { backfillQuickstartXUsage } = await import("./backfill-quickstart-x-usage.ts");
const dry = await backfillQuickstartXUsage.run({ team_id: "team" });
expect(dry.scanned).toBe(3); expect(seen.size).toBe(0); expect(syncs).toBe(0); expect(writes).toEqual([]);
let result = await backfillQuickstartXUsage.run({ team_id: "team", dry_run: false, batch_size: 1, max_batches: 1, accept_caption_reconstruction: true });
expect(result.resume.result_after).toBe("r1"); expect(writes).toEqual([]);
while (result.resume) result = await backfillQuickstartXUsage.run({ team_id: "team", dry_run: false, batch_size: 1, max_batches: 1,
  accept_caption_reconstruction: true, resume: result.resume });
expect(seen.size).toBe(2); expect(writes).toHaveLength(1);
const rerun = await backfillQuickstartXUsage.run({ team_id: "team", dry_run: false });
expect(rerun.recorded).toBe(0); expect(seen.size).toBe(2);
expect(queries).toContainEqual(["created_at", entitlement.start]);
expect(queries).toContainEqual(["created_at", entitlement.end]);
expect(queries).toContainEqual(["social_posts.projects.is_system", true]);
expect(queries).toContainEqual(["social_provider_connections.provider", "x"]);
fail = true; writes.length = 0;
const missing = await backfillQuickstartXUsage.run({ team_id: "team", dry_run: false, accept_caption_reconstruction: true });
expect(missing.reports[0].errors).toBe(1); expect(writes).toEqual([]);
await expect(backfillQuickstartXUsage.run({ resume: { team_id: "team", start: "old", end: "old" } })).rejects.toThrow("Billing period changed");
`;

test("X backfill dry-run, batching, resumability, rerun dedup, scope, period and missing-data gates", async () => {
  const child = Bun.spawn([process.execPath, "--eval", harness], {
    cwd: __dirname,
    env: process.env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect({ code, stdout, stderr }).toEqual({ code: 0, stdout: "", stderr: "" });
});
