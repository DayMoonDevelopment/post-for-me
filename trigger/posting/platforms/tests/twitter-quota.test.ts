import { expect, test } from "bun:test";

const harness = String.raw`
import { expect, mock } from "bun:test";
const scenario = process.env.SCENARIO;
const events = [];
const sideEffects = [];
const linkedResults = [];
const general = scenario === "general";
const attempt = scenario === "oom-retry" ? 2 : 1;
const platform = general ? "instagram" : "x";
const isSystemProject = scenario !== "custom";
const trimmedLink = scenario === "trimmed-link";
const expectedText = trimmedLink ? "a".repeat(280) : "example.com";
process.env.QUICKSTART_X_ENFORCEMENT_ENABLED = "true";
console.error = () => {};
const tweet = mock(async ({ text }) => {
  events.push("tweet");
  expect(text).toBe(expectedText);
  if (scenario === "timeout") throw new Error("timeout");
  if (scenario === "rejected") throw Object.assign(new Error("rejected"), { code: 403 });
  if (scenario === "server-error") throw Object.assign(new Error("server"), { code: 503 });
  return { data: { id: "provider-id" } };
});
mock.module("twitter-api-v2", () => ({ TwitterApi: class { v2 = { tweet }; } }));
mock.module("../instagram-post-client.ts", () => ({ InstagramPostClient: class {
  supportedMediaTypes = ["image"];
  async post({ postId, account }) {
    events.push("publish");
    return { success: true, post_id: postId, provider_connection_id: account.id, provider_post_id: "provider-id" };
  }
} }));
mock.module("stripe", () => ({ default: class { billing = { meterEvents: { create: async () => { sideEffects.push("meter"); } } }; } }));
mock.module("@trigger.dev/sdk", () => ({
  task: (definition) => definition,
  tags: { add: async () => {} },
  idempotencyKeys: { create: async () => "key" },
  logger: { warn: () => {}, info: () => {}, error: () => {} },
  tasks: { trigger: async (id) => { sideEffects.push(id); }, triggerAndWait: async () => {
  events.push("upload"); if (scenario === "upload-failure") throw new Error("upload failed");
  return { ok: true, output: { success: true, mediaId: "media-id" } };
}}, wait: { for: async () => {} } }));
mock.module("@supabase/supabase-js", () => ({ createClient: () => ({
  rpc: (name, args) => ({ abortSignal: async () => {
    if (name === "link_team_credit_post_result") {
      linkedResults.push(args.p_result_id);
      return { error: null };
    }
    if (name === "reserve_team_credit") {
      events.push("reserve");
      expect(args).toMatchObject({ p_team_id: "team", p_post_id: "post", p_account_id: "account",
        p_slot: "post", p_content_type: "image", p_has_link: !general && !trimmedLink, p_enforce: !general && isSystemProject,
        p_trigger_run_id: "run-test", p_trigger_attempt: attempt });
      if (scenario === "quota") return { data: { status: "quota_link", cap: 20, reset_at: "reset" } };
      if (scenario === "lookup-failure") return { error: new Error("database unavailable") };
      if (scenario === "replay") return { data: { status: "consumed", result: {
        success: true, post_id: "post", provider_connection_id: "account", provider_post_id: "known-id" } } };
      return { data: { status: "admitted", id: 7 } };
    }
    expect(name).toBe("transition_team_credit");
    expect(args.p_id).toBe(7);
    expect(args.p_post_result_id).toBe("new-result");
    events.push(args.p_status);
    if (args.p_status === "consumed") {
      expect(args.p_provider_post_id).toBe("provider-id");
      if (scenario === "finalize-failure") return { error: new Error("database unavailable") };
    }
    return { error: null };
  } }),
  from: (table) => {
    const existing = { eq: () => existing, limit: async () => ({ data: [{ id: "old-result" }] }) };
    return {
      select: () => existing,
      insert: (result) => table === "social_post_results"
        ? { select: () => ({ single: async () => {
            if (scenario === "no-result") throw new Error("result write interrupted");
            return { data: { ...result, id: "new-result" } };
          } }) }
        : Promise.resolve({ error: null }),
    };
  },
}) }));
const { postToPlatform } = await import("../../post-to-platform.ts");
const run = postToPlatform.run({ teamId: "team", projectId: "project", stripeCustomerId: "customer", isSystemProject,
  platform, postId: "post", account: { id: "account", provider: platform, access_token: "token",
    access_token_expires_at: new Date(Date.now() + 30 * 86400_000), social_provider_metadata: { connection_type: "oauth2" } },
  appCredentials: { app_id: "app", app_secret: "secret" }, caption: trimmedLink ? expectedText + " https://example.com" : expectedText,
  media: [{ type: "image", url: "image" }], platformConfig: { quote_tweet_id: "quote-id" } },
  { ctx: { run: { id: "run-test" }, attempt: { number: attempt } } });
if (scenario === "no-result") {
  await expect(run).rejects.toThrow("result write interrupted");
  expect(events).toEqual(["reserve", "upload", "tweet"]);
} else {
const result = await run;
expect(linkedResults).toEqual(scenario === "replay" ? ["old-result"] : []);
if (["quota", "lookup-failure"].includes(scenario)) {
  expect(result.success).toBe(false); expect(events).toEqual(["reserve"]);
  if (scenario === "quota") expect(result.details.x_quota).toEqual({ code: "quota_link", cap: 20, reset_at: "reset" });
  if (scenario === "lookup-failure") expect(result.details.x_quota.code).toBe("quota_unavailable");
} else if (scenario === "replay") {
  expect(result.success).toBe(true); expect(result.provider_post_id).toBe("known-id");
  expect(result.details?.x_quota_replay).toBeUndefined(); expect(events).toEqual(["reserve"]);
  expect(sideEffects).toEqual([]);
} else if (scenario === "upload-failure") {
  expect(result.success).toBe(false); expect(events).toEqual(["reserve", "upload", "released"]);
} else if (["timeout", "server-error", "rejected"].includes(scenario)) {
  expect(result.success).toBe(false);
  expect(events).toEqual(["reserve", "upload", "tweet", "released"]);
} else if (general) {
  expect(result.success).toBe(true);
  expect(events).toEqual(["reserve", "publish", "consumed"]);
  expect(sideEffects).toEqual(["meter", "increment-team-usage", "process-webhooks"]);
} else {
  expect(result.success).toBe(true);
  expect(events).toEqual(["reserve", "upload", "tweet", "consumed"]);
  expect(sideEffects).toEqual(["meter", "increment-team-usage", "process-webhooks"]);
}
}
`;
for (const scenario of [
  "success",
  "oom-retry",
  "general",
  "trimmed-link",
  "custom",
  "quota",
  "lookup-failure",
  "replay",
  "timeout",
  "server-error",
  "rejected",
  "upload-failure",
  "no-result",
  "finalize-failure",
]) {
  test(`X publication ledger boundary: ${scenario}`, async () => {
    const child = Bun.spawn([process.execPath, "--eval", harness], {
      cwd: __dirname,
      env: { ...process.env, SCENARIO: scenario },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect({ code, stdout, stderr }).toEqual({
      code: 0,
      stdout: "",
      stderr: "",
    });
  });
}
