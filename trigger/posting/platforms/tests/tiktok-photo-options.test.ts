import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { logger, tasks } from "@trigger.dev/sdk";
import axios from "axios";
import { TikTokPostClient } from "../tiktok-post-client";
import { TikTokBusinessPostClient } from "../tiktok_business-post-client";
import { resolvePlatformConfiguration } from "../../resolve-platform-configuration";
import type {
  PostMedia,
  SocialAccount,
  TiktokConfiguration,
} from "../../post.types";

afterEach(() => mock.restore());

const image = (id: number): PostMedia => ({
  id: `image-${id}`,
  type: "image",
  url: `https://example.com/${id}.jpg`,
  skip_processing: true,
});

async function publish(
  platformConfig: TiktokConfiguration,
  media = [image(0), image(1)],
) {
  const client = new TikTokPostClient({ app_id: "app", app_secret: "secret" });
  const signed = spyOn(client, "getSignedUrlForFile").mockImplementation(
    async (medium) => medium.url,
  );
  spyOn(logger, "info").mockImplementation(() => {});
  const post = spyOn(axios, "post").mockImplementation((async (url: string) => {
    if (url.includes("/status/")) {
      return {
        data: JSON.stringify({
          data: {
            status: platformConfig.is_draft
              ? "SEND_TO_USER_INBOX"
              : "PUBLISH_COMPLETE",
            publicaly_available_post_id: ["public-id"],
          },
        }),
      };
    }
    return {
      data: { data: { creator_username: "tester", publish_id: "publish-id" } },
    };
  }) as typeof axios.post);
  post.mockClear();
  const result = await client.post({
    postId: "post",
    account: { id: "account", access_token: "token" } as SocialAccount,
    caption: "caption",
    media,
    platformConfig,
  });
  const init = post.mock.calls.find(([url]) => url.includes("/content/init/"));
  return { result, payload: init?.[1] as any, signed, post };
}

for (const is_draft of [false, true]) {
  for (const is_ai_generated of [undefined, false, true]) {
    test(`photo payload: draft=${is_draft}, AI=${is_ai_generated}`, async () => {
      const { result, payload } = await publish({
        is_draft,
        is_ai_generated,
        photo_cover_index: 1,
      });
      expect(result.success).toBe(true);
      expect(payload.source_info).toEqual({
        source: "PULL_FROM_URL",
        photo_cover_index: 1,
        photo_images: [image(0).url, image(1).url],
      });
      expect(payload.post_mode).toBe(is_draft ? "MEDIA_UPLOAD" : "DIRECT_POST");
      expect(payload.media_type).toBe("PHOTO");
      expect(payload.is_aigc).toBe(is_ai_generated);
      expect(Object.hasOwn(payload, "is_aigc")).toBe(
        is_ai_generated !== undefined,
      );
      expect(payload.post_info).not.toHaveProperty("is_aigc");
      if (is_draft)
        expect(payload.post_info).toEqual({
          title: "",
          description: "caption",
        });
      else
        expect(payload.post_info).toMatchObject({
          privacy_level: "PUBLIC_TO_EVERYONE",
          auto_add_music: true,
        });
    });
  }
}

test("omitted cover defaults to the first photo", async () => {
  expect((await publish({})).payload.source_info.photo_cover_index).toBe(0);
});

test("account overrides preserve zero, false, and unoverridden platform values", async () => {
  const config = resolvePlatformConfiguration(
    {
      photo_cover_index: 1,
      is_ai_generated: true,
      is_draft: true,
      title: "title",
    },
    { photo_cover_index: 0, is_ai_generated: false },
  ) as TiktokConfiguration;
  const { payload } = await publish(config);
  expect(payload.source_info.photo_cover_index).toBe(0);
  expect(payload.is_aigc).toBe(false);
  expect(payload.post_mode).toBe("MEDIA_UPLOAD");
  expect(payload.post_info.title).toBe("title");
});

for (const photo_cover_index of [-1, 0.5, NaN, Infinity, 2, "1", null]) {
  test(`rejects invalid cover ${photo_cover_index} before processing or publishing`, async () => {
    const { result, payload, signed } = await publish({
      photo_cover_index,
    } as TiktokConfiguration);
    expect(result.success).toBe(false);
    expect(result.details.error.message).toContain("photo_cover_index");
    expect(payload).toBeUndefined();
    expect(signed).not.toHaveBeenCalled();
  });
}

test("cover validation uses the sliced and video-filtered outgoing list", async () => {
  const media = Array.from({ length: 33 }, (_, i) => image(i));
  media[1] = { ...media[1], type: "video" };
  const valid = await publish({ photo_cover_index: 30 }, media);
  expect(valid.payload.source_info.photo_images).toHaveLength(31);
  expect(valid.payload.source_info.photo_images[30]).toBe(image(31).url);
  const invalid = await publish({ photo_cover_index: 31 }, media);
  expect(invalid.result.success).toBe(false);
  expect(invalid.payload).toBeUndefined();
});

test("photo cover on video fails instead of silently disappearing", async () => {
  const dispatch = spyOn(tasks, "triggerAndWait");
  dispatch.mockClear();
  const { result } = await publish({ photo_cover_index: 0 }, [
    { ...image(0), type: "video" },
  ]);
  expect(result.success).toBe(false);
  expect(result.details.error.message).toContain(
    "only supported for photo posts",
  );
  expect(dispatch).not.toHaveBeenCalled();
});

test("TikTok Business rejects the regular TikTok-only cover option", async () => {
  const client = new TikTokBusinessPostClient({
    app_id: "app",
    app_secret: "secret",
  });
  const post = spyOn(axios, "post");
  post.mockClear();
  const result = await client.post({
    postId: "post",
    account: { id: "account", access_token: "token" } as SocialAccount,
    caption: "caption",
    media: [image(0)],
    platformConfig: { photo_cover_index: 0 } as any,
  });
  expect(result.success).toBe(false);
  expect(result.details.error.message).toContain("not TikTok Business");
  expect(post).not.toHaveBeenCalled();
});

for (const is_draft of [false, true]) {
  test(`video AI mapping remains in post_info (draft=${is_draft})`, async () => {
    const dispatch = spyOn(tasks, "triggerAndWait").mockResolvedValue({
      ok: true,
      output: {
        success: true,
        publishId: "publish-id",
        requests: [],
        responses: [],
      },
    } as any);
    dispatch.mockClear();
    const { result } = await publish({ is_draft, is_ai_generated: true }, [
      { ...image(0), type: "video" },
    ]);
    expect(result.success).toBe(true);
    expect(dispatch).toHaveBeenCalledWith(
      "upload-tiktok-video",
      expect.objectContaining({
        postUrl: is_draft
          ? "https://open.tiktokapis.com/v2/post/publish/inbox/video/init/"
          : "https://open.tiktokapis.com/v2/post/publish/video/init/",
        initBody: { post_info: expect.objectContaining({ is_aigc: true }) },
      }),
    );
  });
}

test("invalid photo AI disclosure fails before publishing", async () => {
  const { result, payload } = await publish({
    is_ai_generated: "false",
  } as any);
  expect(result.success).toBe(false);
  expect(result.details.error.message).toContain(
    "is_ai_generated must be a boolean",
  );
  expect(payload).toBeUndefined();
});
