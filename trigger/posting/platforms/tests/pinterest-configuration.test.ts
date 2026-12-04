import { expect, test } from "bun:test";

const harness = String.raw`
import { expect, mock, spyOn } from "bun:test";
import axios from "axios";
const input = JSON.parse(process.env.INPUT);
const published = [];
const child = mock(async () => ({ ok: true, output: { success: true, mediaId: "123", requests: [], responses: [] } }));
mock.module("@trigger.dev/sdk", () => ({ tasks: { triggerAndWait: child }, wait: { for: mock(async () => {}) } }));
const get = spyOn(axios, "get").mockImplementation(async (url) => {
  if (url.includes("/media/")) return { data: { status: "succeeded" } };
  return { data: { items: [{ id: "default" }] } };
});
spyOn(axios, "post").mockImplementation(async (url, body) => {
  expect(url).toBe(input.sandbox ? "https://api-sandbox.pinterest.com/v5/pins" : "https://api.pinterest.com/v5/pins");
  published.push(body);
  return { data: { id: "456" } };
});
console.error = () => {};
const { PinterestPostClient } = await import("../pinterest-post-client.ts");
const { resolvePlatformConfiguration } = await import("../../resolve-platform-configuration.ts");
const client = new PinterestPostClient({ app_id: "app", app_secret: "secret" });
const result = await client.post({
  postId: "post", account: { id: "account", access_token: "token", social_provider_metadata: { is_sandbox: input.sandbox } },
  caption: "caption", media: input.media,
  platformConfig: resolvePlatformConfiguration(input.platform, input.account),
});
if (input.error) {
  expect(result.success).toBe(false);
  expect(result.details.error).toContain(input.error);
  expect(published).toHaveLength(0);
  expect(child).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
} else {
  expect(result.success).toBe(true);
  expect(published).toEqual([{ board_id: "default", title: "caption", description: "caption", link: undefined, ...input.expected }]);
  expect(child.mock.calls.length).toBe(input.media[0].type === "video" ? 1 : 0);
}
`;

const image = (id: number) => ({
  id: String(id),
  type: "image",
  url: `https://example.com/${id}.jpg`,
});
const video = { id: "v", type: "video", url: "https://example.com/v.mp4" };
const images = [image(1), image(2)];
const firstImage = { source_type: "image_url", url: images[0].url };
const multipleImages = {
  source_type: "multiple_image_urls",
  items: images.map(({ url }) => ({ url })),
};

const cases = [
  {
    name: "default keeps first media",
    media: images,
    expected: { media_source: firstImage },
  },
  {
    name: "first board only",
    media: images,
    platform: {
      board_ids: ["11", "22"],
      board_section_id: "33",
      parent_pin_id: "44",
      dominant_color: "#6E7874",
      ai_disclosures: { values: ["AI_MODIFIED", "SYNTHETIC_PERFORMER"] },
    },
    expected: {
      board_id: "11",
      board_section_id: "33",
      parent_pin_id: "44",
      dominant_color: "#6E7874",
      ai_disclosures: { values: ["AI_MODIFIED", "SYNTHETIC_PERFORMER"] },
      media_source: firstImage,
    },
  },
  {
    name: "multiple images without index",
    media: images,
    platform: { media_source: { source_type: "multiple_image_urls" } },
    expected: { media_source: multipleImages },
  },
  {
    name: "last valid starting card",
    media: images,
    platform: {
      media_source: { source_type: "multiple_image_urls", index: 1 },
    },
    expected: { media_source: { ...multipleImages, index: 1 } },
  },
  {
    name: "account replaces nested source and AI declarations, preserves zero",
    media: images,
    platform: {
      media_source: { source_type: "multiple_image_urls", index: 1 },
      ai_disclosures: { values: ["AI_MODIFIED"] },
      dominant_color: "#123456",
    },
    account: {
      media_source: { source_type: "multiple_image_urls", index: 0 },
      ai_disclosures: { values: [] },
    },
    expected: {
      media_source: { ...multipleImages, index: 0 },
      ai_disclosures: { values: [] },
      dominant_color: "#123456",
    },
  },
  {
    name: "whole object replacement drops platform index",
    media: images,
    platform: {
      media_source: { source_type: "multiple_image_urls", index: 1 },
      board_ids: ["11"],
    },
    account: {
      media_source: { source_type: "multiple_image_urls" },
      board_ids: ["22", "33"],
    },
    expected: { board_id: "22", media_source: multipleImages },
  },
  {
    name: "video explicit cover beats timestamp",
    media: [
      {
        ...video,
        thumbnail_url: "https://example.com/cover.jpg",
        thumbnail_timestamp_ms: 2500,
      },
    ],
    expected: {
      media_source: {
        source_type: "video_id",
        media_id: "123",
        cover_image_url: "https://example.com/cover.jpg",
      },
    },
  },
  {
    name: "video timestamp in seconds",
    media: [{ ...video, thumbnail_timestamp_ms: 2500 }],
    expected: {
      media_source: {
        source_type: "video_id",
        media_id: "123",
        cover_image_key_frame_time: 3,
      },
    },
  },
  {
    name: "video timestamp zero and sandbox",
    sandbox: true,
    media: [{ ...video, thumbnail_timestamp_ms: 0 }],
    expected: {
      media_source: {
        source_type: "video_id",
        media_id: "123",
        cover_image_key_frame_time: 0,
      },
    },
  },
  {
    name: "video default",
    media: [video],
    expected: {
      media_source: {
        source_type: "video_id",
        media_id: "123",
        cover_image_key_frame_time: 0,
      },
    },
  },
  ...[-1, 2, 0.5, false].map((index) => ({
    name: `invalid index ${index}`,
    media: images,
    platform: { media_source: { source_type: "multiple_image_urls", index } },
    error: "zero-based index",
  })),
  ...[
    [image(1)],
    [...images, video],
    Array.from({ length: 6 }, (_, i) => image(i)),
  ].map((media, i) => ({
    name: `invalid multiple-image media ${i}`,
    media,
    platform: { media_source: { source_type: "multiple_image_urls" } },
    error: "2–5 images",
  })),
  ...[
    { board_section_id: "no" },
    { parent_pin_id: 123 },
    { dominant_color: "red" },
    { ai_disclosures: { values: ["OTHER"] } },
    { ai_disclosures: false },
    { media_source: { source_type: "pin_url" } },
  ].map((platform, i) => ({
    name: `invalid configuration ${i}`,
    media: images,
    platform,
    error: "Pinterest",
  })),
];

for (const input of cases) {
  test(`Pinterest configuration: ${input.name}`, async () => {
    const child = Bun.spawn([process.execPath, "--eval", harness], {
      cwd: __dirname,
      env: { ...process.env, INPUT: JSON.stringify(input) },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect({ exitCode, stdout, stderr }).toEqual({
      exitCode: 0,
      stdout: "",
      stderr: "",
    });
  });
}
