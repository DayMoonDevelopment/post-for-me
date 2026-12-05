import { expect, test } from "bun:test";

// Run real client code with SDK mocks isolated from other test files.
const harness = String.raw`
import { expect, mock } from "bun:test";
const scenario = JSON.parse(process.env.SCENARIO);
const upload = mock(async () => ({ ok: true, output: { success: true, mediaId: "uploaded" } }));
const metadata = mock(async () => {});
const tweet = mock(async (payload) => {
  expect(payload).toEqual({ text: "caption", ...scenario.expected });
  if (scenario.providerError) throw new Error("Edit unavailable");
  return { data: { id: "new-version" } };
});
mock.module("twitter-api-v2", () => ({ TwitterApi: class {
  v2 = { tweet, createMediaMetadata: metadata };
  v1 = { createMediaMetadata: metadata };
} }));
mock.module("@trigger.dev/sdk", () => ({ tasks: { triggerAndWait: upload }, wait: { for: async () => {} } }));
const { resolvePlatformConfiguration } = await import("../../resolve-platform-configuration.ts");
const { TwitterPostClient } = await import("../twitter-post-client.ts");
const config = resolvePlatformConfiguration(scenario.platform, scenario.account);
const before = JSON.stringify(config);
const client = new TwitterPostClient({ app_id: "app", app_secret: "secret" });
console.error = () => {};
const result = await client.post({
  postId: "post", account: { id: "account", access_token: "token", refresh_token: "secret",
    social_provider_metadata: { connection_type: process.env.AUTH } },
  caption: "caption", media: scenario.media ?? [], platformConfig: config,
});
expect(JSON.stringify(config)).toBe(before);
expect(result.success).toBe(!scenario.error && !scenario.providerError);
if (scenario.error) {
  expect(result.error_message).toContain(scenario.error);
  expect(upload).toHaveBeenCalledTimes(0);
  expect(tweet).toHaveBeenCalledTimes(0);
} else {
  expect(tweet).toHaveBeenCalledTimes(1);
  if (scenario.providerError) expect(result.error_message).toContain("Edit unavailable");
  else expect(result.provider_post_id).toBe("new-version");
}
if (scenario.altText) expect(metadata).toHaveBeenCalledWith("uploaded", { alt_text: { text: "description" } });
`;

const photo = {
  type: "image",
  url: "https://example.com/photo.jpg",
  alt_text: "description",
};
const scenarios = [
  {
    name: "ten photo tags",
    platform: {
      tagged_user_ids: Array.from({ length: 10 }, (_, i) => String(i + 1)),
    },
    media: [photo],
    expected: {
      media: {
        media_ids: ["uploaded"],
        tagged_user_ids: Array.from({ length: 10 }, (_, i) => String(i + 1)),
      },
    },
  },
  {
    name: "tags reject poll",
    platform: {
      tagged_user_ids: ["123"],
      poll: { options: ["a", "b"], duration_minutes: 5 },
    },
    media: [photo],
    error: "requires 1-4 photos",
  },
  {
    name: "tags reject quote",
    platform: { tagged_user_ids: ["123"], quote_tweet_id: "456" },
    media: [photo],
    error: "requires 1-4 photos",
  },
  { name: "defaults", platform: {}, expected: {} },
  {
    name: "place override",
    platform: { geo: { place_id: "old" } },
    account: { geo: { place_id: "new" } },
    expected: { geo: { place_id: "new" } },
  },
  {
    name: "reply exclusions",
    platform: { reply_to_tweet_id: "123", exclude_reply_user_ids: ["456"] },
    expected: {
      reply: { in_reply_to_tweet_id: "123", exclude_reply_user_ids: ["456"] },
    },
  },
  {
    name: "empty exclusions override",
    platform: { reply_to_tweet_id: "123", exclude_reply_user_ids: ["456"] },
    account: { exclude_reply_user_ids: [] },
    expected: {
      reply: { in_reply_to_tweet_id: "123", exclude_reply_user_ids: [] },
    },
  },
  {
    name: "photo tags and alt text",
    media: [photo],
    altText: true,
    platform: { tagged_user_ids: ["123"] },
    account: { tagged_user_ids: ["456"] },
    expected: { media: { media_ids: ["uploaded"], tagged_user_ids: ["456"] } },
  },
  {
    name: "empty tags",
    media: [photo],
    platform: { tagged_user_ids: [] },
    expected: { media: { media_ids: ["uploaded"], tagged_user_ids: [] } },
  },
  {
    name: "edit and false disclosures",
    platform: { edit_options: { previous_post_id: "123" }, made_with_ai: true },
    account: {
      edit_options: { previous_post_id: "456" },
      made_with_ai: false,
      paid_partnership: false,
    },
    expected: {
      edit_options: { previous_post_id: "456" },
      made_with_ai: false,
      paid_partnership: false,
    },
  },
  {
    name: "edit failure never creates",
    platform: { edit_options: { previous_post_id: "123" } },
    expected: { edit_options: { previous_post_id: "123" } },
    providerError: true,
  },
  {
    name: "exclusions require target",
    platform: { exclude_reply_user_ids: [] },
    error: "requires reply_to_tweet_id",
  },
  {
    name: "tags require photos",
    platform: { tagged_user_ids: ["123"] },
    error: "requires 1-4 photos",
  },
  {
    name: "tags reject video",
    platform: { tagged_user_ids: ["123"] },
    media: [{ ...photo, type: "video" }],
    error: "requires 1-4 photos",
  },
  {
    name: "tags reject GIF",
    platform: { tagged_user_ids: ["123"] },
    media: [{ ...photo, stored: { contentType: "image/gif" } }],
    error: "requires 1-4 photos",
  },
  {
    name: "tag limit",
    platform: { tagged_user_ids: Array(11).fill("123") },
    media: [photo],
    error: "at most 10",
  },
  {
    name: "photo limit",
    platform: { tagged_user_ids: ["123"] },
    media: Array(5).fill(photo),
    error: "requires 1-4 photos",
  },
  {
    name: "invalid tag",
    platform: { tagged_user_ids: [0] },
    error: "numeric user IDs",
  },
  {
    name: "zero is not an ID number",
    platform: { edit_options: { previous_post_id: 0 } },
    error: "numeric post ID",
  },
  {
    name: "no deep merge of edit options",
    platform: { edit_options: { previous_post_id: "123" } },
    account: { edit_options: {} },
    error: "numeric post ID",
  },
  {
    name: "invalid place",
    platform: { geo: { place_id: "" } },
    error: "nonempty place ID",
  },
  {
    name: "edit community",
    platform: {
      edit_options: { previous_post_id: "123" },
      community_id: "456",
    },
    error: "cannot contain polls or community",
  },
  {
    name: "edit poll",
    platform: {
      edit_options: { previous_post_id: "123" },
      poll: { options: ["a", "b"], duration_minutes: 5 },
    },
    error: "cannot contain polls or community",
  },
  {
    name: "poll preserved without mutation",
    platform: { poll: { options: ["a", "b"], duration_minutes: 5 } },
    expected: { poll: { options: ["a", "b"], duration_minutes: 5 } },
  },
  {
    name: "community and quote preserved",
    platform: {
      community_id: "123",
      quote_tweet_id: "456",
      reply_settings: "following",
    },
    expected: {
      community_id: "123",
      quote_tweet_id: "456",
      reply_settings: "following",
    },
  },
];

for (const auth of ["oauth1", "oauth2"]) {
  for (const scenario of scenarios) {
    test(`X ${scenario.name} (${auth})`, async () => {
      const child = Bun.spawn([process.execPath, "--eval", harness], {
        cwd: __dirname,
        env: { ...process.env, AUTH: auth, SCENARIO: JSON.stringify(scenario) },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      expect({ stdout, stderr, exitCode }).toEqual({
        stdout: "",
        stderr: "",
        exitCode: 0,
      });
    });
  }
}
