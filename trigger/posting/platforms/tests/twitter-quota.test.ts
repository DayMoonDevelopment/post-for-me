import { expect, test } from "bun:test";

const harness = String.raw`
import { expect, mock } from "bun:test";
const scenario = process.env.SCENARIO;
const events = [];
console.error = () => {};
const tweet = mock(async () => {
  events.push("tweet");
  if (scenario === "timeout") throw new Error("timeout");
  if (scenario === "rejected") throw Object.assign(new Error("rejected"), { code: 403 });
  if (scenario === "server-error") throw Object.assign(new Error("server"), { code: 503 });
  return { data: { id: "provider-id" } };
});
mock.module("twitter-api-v2", () => ({ TwitterApi: class { v2 = { tweet }; } }));
mock.module("@trigger.dev/sdk", () => ({ logger: { warn: () => {} }, tasks: { triggerAndWait: async () => {
  events.push("upload"); if (scenario === "upload-failure") throw new Error("upload failed");
  return { ok: true, output: { success: true, mediaId: "media-id" } };
}}, wait: { for: async () => {} } }));
const { TwitterPostClient } = await import("../twitter-post-client.ts");
const { XQuotaError } = await import("../../../usage/credit-allocations.ts");
const reserve = async (post, account, text, hasLink) => {
  events.push("reserve"); expect(text).toBe("example.com"); expect(hasLink).toBe(true);
  if (scenario === "quota") throw new XQuotaError({ code: "quota_link", cap: 20, reset_at: "reset" });
  if (scenario === "lookup-failure") throw new Error("Stripe unavailable");
  if (scenario === "replay") return { replay: { success: true, post_id: post, provider_connection_id: account, provider_post_id: "known-id" } };
  return { transition: async (state, result) => {
    events.push(state);
    if (state === "consumed") { expect(result.provider_post_id).toBe("provider-id"); if (scenario === "finalize-failure") throw new Error("DB down"); }
  }};
};
const client = new TwitterPostClient({ app_id: "app", app_secret: "secret" }, reserve);
const result = await client.post({ postId: "post", account: { id: "account", access_token: "token", social_provider_metadata: { connection_type: "oauth2" } },
  caption: "example.com", media: [{ type: "image", url: "image" }], platformConfig: { quote_tweet_id: "quote-id" } });
if (["quota", "lookup-failure"].includes(scenario)) {
  expect(result.success).toBe(false); expect(events).toEqual(["reserve"]);
  if (scenario === "quota") expect(result.details.x_quota).toEqual({ code: "quota_link", cap: 20, reset_at: "reset" });
} else if (scenario === "replay") {
  expect(result.success).toBe(true); expect(result.provider_post_id).toBe("known-id");
  expect(result.details.x_quota_replay).toBe(true); expect(events).toEqual(["reserve"]);
} else if (scenario === "upload-failure") {
  expect(result.success).toBe(false); expect(events).toEqual(["reserve", "upload", "released"]);
} else if (["timeout", "server-error", "rejected"].includes(scenario)) {
  expect(result.success).toBe(false);
  expect(events).toEqual(["reserve", "upload", "submitting", "tweet", scenario === "rejected" ? "released" : "ambiguous"]);
} else {
  expect(result.success).toBe(true); expect(result.details.quota_recording_pending).toBe(scenario === "finalize-failure");
  expect(events).toEqual(["reserve", "upload", "submitting", "tweet", "consumed"]);
}
`;
for (const scenario of [
  "success",
  "quota",
  "lookup-failure",
  "replay",
  "timeout",
  "server-error",
  "rejected",
  "upload-failure",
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
