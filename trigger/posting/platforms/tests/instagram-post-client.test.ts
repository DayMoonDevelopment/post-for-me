import { beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import type {
  PlatformAppCredentials,
  InstagramConfiguration,
  PostMedia,
  SocialAccount,
} from "../../post.types";
import { resolvePlatformConfiguration } from "../../resolve-platform-configuration";

// PFM-1218 / PFM-1209: Instagram post failures (a single container-creation
// call, a carousel item, the carousel parent container, or the publish call)
// were flattened into a generic string (`error.response.data.error.message`)
// and then re-thrown as a plain `new Error(string)`, which discards the
// original axios error's `.response` on every re-throw. By the time the
// top-level `post()` catch built the PostResult, there was nothing left to
// put in `details` beyond a flattened string (or, for the raw-Error-object
// case, `{}` once inserted into jsonb — `Error.message` isn't enumerable).
// These tests exercise the fix via the public `post()` API: Instagram's full
// structured error body (`code`, `error_subcode`, etc.) must reach
// `PostResult.details`.

function makeGraphError({
  status = 400,
  message,
  code,
  error_subcode,
}: {
  status?: number;
  message: string;
  code?: number;
  error_subcode?: number;
}) {
  const err: any = new Error(message);
  err.isAxiosError = true;
  err.response = {
    status,
    data: { error: { message, code, error_subcode } },
  };
  return err;
}

let createMediaBehaviors: Array<() => unknown>;
let createMediaCallCount: number;
let carouselParentBehavior: (() => unknown) | null;
let publishBehavior: (() => unknown) | null;
let statusBehavior: (() => unknown) | null;
let getPostUrlBehavior: (() => unknown) | null;

const axiosPost = mock(async (url: string, payload?: any) => {
  if (url.endsWith("/media_publish")) {
    if (publishBehavior) return publishBehavior();
    return { data: { id: "platform_post_1" } };
  }

  if (url.endsWith("/media")) {
    if (payload?.media_type === "CAROUSEL") {
      if (carouselParentBehavior) return carouselParentBehavior();
      return { data: { id: "carousel_container_1" } };
    }

    const behavior = createMediaBehaviors[createMediaCallCount];
    createMediaCallCount++;
    if (behavior) return behavior();
    return { data: { id: `container_${createMediaCallCount}` } };
  }

  throw new Error(`Unhandled axios.post url in test: ${url}`);
});

const axiosGet = mock(async (url: string, config?: any) => {
  if (config?.params?.fields?.startsWith("status_code")) {
    if (statusBehavior) return statusBehavior();
    return { data: { status_code: "FINISHED" } };
  }

  if (config?.params?.fields === "permalink,media_type") {
    if (getPostUrlBehavior) return getPostUrlBehavior();
    return { data: { permalink: "https://instagram.com/p/xyz" } };
  }

  throw new Error(`Unhandled axios.get url in test: ${url}`);
});

mock.module("axios", () => ({
  default: { get: axiosGet, post: axiosPost },
}));

const waitFor = mock(async (_opts: { seconds: number }) => undefined);

mock.module("@trigger.dev/sdk", () => {
  // `require` (not `import`) is required here: an async `import()` inside
  // this factory re-enters bun's mock resolution for the same specifier and
  // deadlocks, whereas a synchronous `require()` resolves to the real module.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const actual: typeof import("@trigger.dev/sdk") = require("@trigger.dev/sdk");
  return {
    ...actual,
    wait: {
      ...actual.wait,
      for: waitFor,
    },
  };
});

let InstagramPostClient: typeof import("../instagram-post-client").InstagramPostClient;

beforeAll(async () => {
  ({ InstagramPostClient } = await import("../instagram-post-client"));
});

beforeEach(() => {
  createMediaBehaviors = [];
  createMediaCallCount = 0;
  carouselParentBehavior = null;
  publishBehavior = null;
  statusBehavior = null;
  getPostUrlBehavior = null;
  axiosPost.mockClear();
  axiosGet.mockClear();
  waitFor.mockClear();
});

const appCredentials: PlatformAppCredentials = {
  app_id: "app_1",
  app_secret: "secret",
};

const makeAccount = (): SocialAccount => ({
  provider: "instagram",
  id: "spc_1",
  social_provider_user_name: "test_account",
  access_token: "token_1",
  refresh_token: null,
  access_token_expires_at: null,
  refresh_token_expires_at: null,
  social_provider_user_id: "ig_1",
  social_provider_metadata: null,
});

// Video media skips `#transformImage`'s sharp/image-upload pipeline
// entirely (it only calls the trivial `getSignedUrlForFile` passthrough),
// which keeps these tests focused on the Graph API error-handling paths.
const makeVideoMedium = (id: string): PostMedia => ({
  id,
  url: `https://cdn.example.com/${id}.mp4`,
  type: "video",
});

const makeClient = () => new InstagramPostClient(appCredentials);

const publishSingle = () =>
  makeClient().post({
    postId: "post_1",
    account: makeAccount(),
    caption: "caption",
    media: [makeVideoMedium("media_1")],
    platformConfig: {},
  });

const publishCarousel = () =>
  makeClient().post({
    postId: "post_1",
    account: makeAccount(),
    caption: "caption",
    media: [makeVideoMedium("media_1"), makeVideoMedium("media_2")],
    platformConfig: {},
  });

describe("InstagramPostClient caption add-ons and partnerships", () => {
  const poll = { option_a: "Yes", option_b: "No" };
  const fields = [
    "poll_attachment",
    "is_poll_duration_extended",
    "is_comment_prompt_used",
    "is_paid_partnership",
    "branded_content_sponsor_ids",
  ];

  test("surfaces add-on attachment failure without misreporting an already published post", async () => {
    publishBehavior = () => ({
      data: {
        id: "published",
        caption_add_on_attachment_status: "POLL_CREATION_FAILURE",
      },
    });
    const result = await makeClient().post({
      postId: "post_1",
      account: makeAccount(),
      caption: "Question?",
      media: [makeVideoMedium("video")],
      platformConfig: { poll_attachment: poll },
    });
    expect(result.success).toBe(true);
    expect(result.details.caption_add_on_attachment_status).toBe(
      "POLL_CREATION_FAILURE",
    );
  });

  test("rejects self-sponsorship", async () => {
    const account = { ...makeAccount(), social_provider_user_id: "123" };
    const result = await makeClient().post({
      postId: "post_1",
      account,
      caption: "",
      media: [makeVideoMedium("video")],
      platformConfig: { branded_content_sponsor_ids: ["123"] },
    });
    expect(result.success).toBe(false);
    expect(result.error_message).toContain("itself");
    expect(axiosPost).not.toHaveBeenCalled();
  });

  for (const format of ["image", "reel", "carousel"]) {
    for (const addon of ["poll", "prompt"]) {
      test(`${format} maps ${addon} and partnership options only onto the top-level container`, async () => {
        const image: PostMedia = {
          id: "image",
          type: "image",
          url: "https://cdn.example.com/image.jpg",
          skip_processing: true,
        };
        const media =
          format === "image"
            ? [image]
            : format === "reel"
              ? [makeVideoMedium("video")]
              : [image, makeVideoMedium("video")];
        const platformConfig: InstagramConfiguration = {
          ...(addon === "poll"
            ? {
                poll_attachment: poll,
                is_poll_duration_extended: false,
                is_comment_prompt_used: false,
              }
            : { is_comment_prompt_used: true }),
          is_paid_partnership: true,
          branded_content_sponsor_ids: ["99999999999999999999"],
        };
        const original = JSON.stringify(platformConfig);
        const result = await makeClient().post({
          postId: "post_1",
          account: makeAccount(),
          caption: "  Your choice?  ",
          media,
          platformConfig,
        });
        expect(result.success).toBe(true);
        const parentCalls = axiosPost.mock.calls.filter(
          ([url, payload]) =>
            url.endsWith("/media") && !payload.is_carousel_item,
        );
        expect(parentCalls).toHaveLength(1);
        expect(parentCalls[0][1]).toMatchObject({
          ...platformConfig,
          caption: "Your choice?",
        });
        for (const [url, payload] of axiosPost.mock.calls) {
          if (payload.is_carousel_item || url.endsWith("/media_publish")) {
            for (const field of fields)
              expect(payload).not.toHaveProperty(field);
          }
        }
        expect(JSON.stringify(platformConfig)).toBe(original);
      });
    }
  }

  test("omitted options preserve payload defaults", async () => {
    await publishSingle();
    for (const [, payload] of axiosPost.mock.calls) {
      for (const field of fields) expect(payload).not.toHaveProperty(field);
    }
  });

  test("effective account overrides preserve false, clear sponsors, and replace the whole poll", async () => {
    const platformConfig = resolvePlatformConfiguration(
      {
        poll_attachment: { ...poll, option_c: "Maybe" },
        is_poll_duration_extended: true,
        is_comment_prompt_used: false,
        is_paid_partnership: true,
        branded_content_sponsor_ids: ["123"],
      },
      {
        poll_attachment: { option_a: " New A ", option_b: "New B" },
        is_poll_duration_extended: false,
        is_paid_partnership: false,
        branded_content_sponsor_ids: [],
      },
    );
    const result = await makeClient().post({
      postId: "post_1",
      account: makeAccount(),
      caption: "Question?",
      media: [makeVideoMedium("video")],
      platformConfig,
    });
    expect(result.success).toBe(true);
    expect(axiosPost.mock.calls[0][1]).toMatchObject({
      poll_attachment: { option_a: "New A", option_b: "New B" },
      is_poll_duration_extended: false,
      is_comment_prompt_used: false,
      is_paid_partnership: false,
      branded_content_sponsor_ids: [],
    });
    expect(axiosPost.mock.calls[0][1].poll_attachment).not.toHaveProperty(
      "option_c",
    );
  });

  test("label-only partnership and zero thumbnail offset reach the upload", async () => {
    const result = await makeClient().post({
      postId: "post_1",
      account: makeAccount(),
      caption: "",
      media: [{ ...makeVideoMedium("video"), thumbnail_timestamp_ms: 0 }],
      platformConfig: { is_paid_partnership: true },
    });
    expect(result.success).toBe(true);
    expect(axiosPost.mock.calls[0][1]).toMatchObject({
      is_paid_partnership: true,
      thumb_offset: 0,
    });
    expect(axiosPost.mock.calls[0][1]).not.toHaveProperty(
      "branded_content_sponsor_ids",
    );
  });

  test.each(["metadata", "legacy-token"])(
    "rejects every Facebook-only option for Instagram Login (%s), including false",
    async (kind) => {
      const account = makeAccount();
      if (kind === "metadata")
        account.social_provider_metadata = { connection_type: "instagram" };
      else account.access_token = "IG_legacy";
      for (const platformConfig of [
        { poll_attachment: poll },
        { is_poll_duration_extended: false },
        { is_comment_prompt_used: false },
        { is_paid_partnership: false },
        { branded_content_sponsor_ids: [] },
      ]) {
        const result = await makeClient().post({
          postId: "post_1",
          account,
          caption: "Question?",
          media: [makeVideoMedium("video")],
          platformConfig,
        });
        expect(result.success).toBe(false);
        expect(result.error_message).toContain("Facebook Login");
      }
      expect(axiosPost).not.toHaveBeenCalled();
    },
  );

  test.each([
    { poll_attachment: null },
    { poll_attachment: {} },
    { poll_attachment: { option_a: " ", option_b: "B" } },
    { poll_attachment: { option_a: "A".repeat(26), option_b: "B" } },
    { poll_attachment: { ...poll, option_d: "D" } },
    { poll_attachment: { ...poll, extra: "ignored?" } },
    {
      poll_attachment: Object.fromEntries(
        ["a", "b", "c", "d"].map((key) => [`option_${key}`, '"'.repeat(25)]),
      ),
    },
    { poll_attachment: poll, is_comment_prompt_used: true },
    { is_poll_duration_extended: false },
    { is_poll_duration_extended: true },
    { is_comment_prompt_used: "false" },
    { is_paid_partnership: 0 },
    { branded_content_sponsor_ids: [123] },
    { branded_content_sponsor_ids: ["1", "2", "3"] },
    { branded_content_sponsor_ids: ["1", "1"] },
    { branded_content_sponsor_ids: ["0"] },
    { branded_content_sponsor_ids: ["username"] },
    { branded_content_sponsor_ids: ["123"], is_paid_partnership: false },
  ])(
    "rejects malformed or conflicting options before upload: %j",
    async (platformConfig) => {
      const result = await makeClient().post({
        postId: "post_1",
        account: makeAccount(),
        caption: "Question?",
        media: [makeVideoMedium("video")],
        platformConfig: platformConfig as InstagramConfiguration,
      });
      expect(result.success).toBe(false);
      expect(axiosPost).not.toHaveBeenCalled();
    },
  );

  test.each([{ poll_attachment: poll }, { is_comment_prompt_used: true }])(
    "rejects Stories, empty captions, and unsupported media for %j",
    async (platformConfig) => {
      for (const overrides of [
        { caption: " \r\n\t " },
        { platformConfig: { ...platformConfig, placement: "stories" } },
        { media: [] },
        { media: [{ ...makeVideoMedium("audio"), type: "audio" }] },
      ]) {
        const result = await makeClient().post({
          postId: "post_1",
          account: makeAccount(),
          caption: "Question?",
          media: [makeVideoMedium("video")],
          platformConfig,
          ...overrides,
        });
        expect(result.success).toBe(false);
      }
      expect(axiosPost).not.toHaveBeenCalled();
    },
  );

  test("poll lengths count emoji as single characters", async () => {
    const result = await makeClient().post({
      postId: "post_1",
      account: makeAccount(),
      caption: "Question?",
      media: [makeVideoMedium("video")],
      platformConfig: {
        poll_attachment: { option_a: "😀".repeat(25), option_b: "B" },
      },
    });
    expect(result.success).toBe(true);
  });
});

describe("Instagram API versions", () => {
  test("retains supported defaults and uses the Facebook version for OAuth refresh", async () => {
    const keys = [
      "FACEBOOK_API_VERSION",
      "INSTAGRAM_API_VERSION",
      "FACEBOOK_OAUTH_API_VERSION",
    ] as const;
    const original = keys.map((key) => process.env[key]);
    try {
      for (const key of keys) delete process.env[key];
      const client = makeClient();
      expect(client.getApiBaseUrl(makeAccount())).toBe(
        "https://graph.facebook.com/v25.0",
      );
      expect(
        client.getApiBaseUrl({ ...makeAccount(), access_token: "IG_direct" }),
      ).toBe("https://graph.instagram.com/v23.0");
      await client.refreshAccessToken(makeAccount()).catch(() => undefined);
      expect(axiosGet.mock.calls.at(-1)?.[0]).toBe(
        "https://graph.facebook.com/v25.0/oauth/access_token",
      );
      process.env.FACEBOOK_API_VERSION = "v26.0";
      await makeClient()
        .refreshAccessToken(makeAccount())
        .catch(() => undefined);
      expect(axiosGet.mock.calls.at(-1)?.[0]).toContain(
        "/v26.0/oauth/access_token",
      );
      process.env.FACEBOOK_OAUTH_API_VERSION = "v24.0";
      await makeClient()
        .refreshAccessToken(makeAccount())
        .catch(() => undefined);
      expect(axiosGet.mock.calls.at(-1)?.[0]).toContain(
        "/v24.0/oauth/access_token",
      );
    } finally {
      keys.forEach((key, index) => {
        if (original[index] === undefined) delete process.env[key];
        else process.env[key] = original[index];
      });
    }
  });
});

describe("InstagramPostClient media tag platform filters", () => {
  for (const carousel of [false, true]) {
    test(`matches case and whitespace variants for ${carousel ? "carousel" : "single media"} without changing input`, async () => {
      const tags = [
        "instagram",
        "Instagram",
        "INSTAGRAM",
        " \tInStAgRaM\n",
        "facebook",
      ].flatMap((platform, index) =>
        ["user", "product", "other"].map((type) => ({
          platform,
          type,
          id: `${type}_${index}`,
          x: 0.2,
          y: 0.3,
        })),
      );
      const medium: PostMedia = {
        id: "media_1",
        url: "https://cdn.example.com/photo.jpg",
        type: "image",
        skip_processing: true,
        tags,
      };
      const media = carousel
        ? [medium, { ...medium, id: "media_2" }]
        : [medium];
      const originalInput = JSON.stringify(media);

      const result = await makeClient().post({
        postId: "post_1",
        account: makeAccount(),
        caption: "caption",
        media,
        platformConfig: {},
      });

      expect(result.success).toBe(true);
      const itemCalls = axiosPost.mock.calls.filter(
        ([url, payload]) =>
          url.endsWith("/media") && payload.media_type !== "CAROUSEL",
      );
      expect(itemCalls).toHaveLength(media.length);
      for (const [, payload] of itemCalls) {
        expect(payload.user_tags).toEqual(
          tags
            .slice(0, 12)
            .filter((tag) => tag.type === "user")
            .map((tag) => ({
              username: tag.id,
              x: tag.x,
              y: tag.y,
            })),
        );
        expect(payload.product_tags).toEqual(
          tags
            .slice(0, 12)
            .filter((tag) => tag.type === "product")
            .map((tag) => ({
              product_id: tag.id,
              x: tag.x,
              y: tag.y,
            })),
        );
      }
      expect(JSON.stringify(media)).toBe(originalInput);
    });
  }
});

describe("InstagramPostClient audio selection", () => {
  test("sends audio configuration only on Reel container creation and preserves zero volumes", async () => {
    const audio = {
      audio_id: "99999999999999999999",
      audio_volume: 0,
      video_volume: 0,
    };
    const result = await makeClient().post({
      postId: "post_1",
      account: makeAccount(),
      caption: "caption",
      media: [makeVideoMedium("media_1")],
      platformConfig: {
        audio_configuration: audio,
        audio_name: "Original name",
      },
    });
    expect(result.success).toBe(true);
    const create = axiosPost.mock.calls.find(([url]) => url.endsWith("/media"));
    expect(create?.[1]).toMatchObject({
      media_type: "REELS",
      audio_configuration: audio,
      audio_name: "Original name",
    });
    const publish = axiosPost.mock.calls.find(([url]) =>
      url.endsWith("/media_publish"),
    );
    expect(publish?.[1]).not.toHaveProperty("audio_configuration");
  });

  test("does not add selection fields when omitted", async () => {
    await publishSingle();
    expect(axiosPost.mock.calls[0][1]).not.toHaveProperty(
      "audio_configuration",
    );
  });

  test.each([{ placement: "stories" }, { photo: true }, { carousel: true }])(
    "ignores audio for unsupported media and placements: %j",
    async (options) => {
      const account = makeAccount();
      const video = makeVideoMedium("media_1");
      const media =
        "carousel" in options
          ? [video, video]
          : [
              {
                ...video,
                type: "photo" in options ? "image" : "video",
                skip_processing: true,
              },
            ];
      // Even malformed selection must not fail a post it cannot apply to.
      const platformConfig = {
        audio_configuration: {},
      } as InstagramConfiguration;
      const originalAudio = platformConfig.audio_configuration;
      if ("placement" in options) platformConfig.placement = options.placement;
      const result = await makeClient().post({
        postId: "post_1",
        account,
        caption: "caption",
        media,
        platformConfig,
      });
      expect(result.success).toBe(true);
      expect(axiosPost).toHaveBeenCalled();
      expect(result.details.audio_ignored_reason).toContain(
        "single video Reel",
      );
      for (const [, payload] of axiosPost.mock.calls) {
        expect(payload).not.toHaveProperty("audio_configuration");
      }
      expect(platformConfig.audio_configuration).toBe(originalAudio);
    },
  );

  test.each(["direct", "legacy"])(
    "ignores audio on an unsupported connection: %s",
    async (connection) => {
      const account = makeAccount();
      if (connection === "direct")
        account.social_provider_metadata = { connection_type: "instagram" };
      else account.access_token = "IG_legacy";
      const result = await makeClient().post({
        postId: "post_1",
        account,
        caption: "caption",
        media: [makeVideoMedium("media_1")],
        platformConfig: { audio_configuration: {} } as InstagramConfiguration,
      });
      expect(result.success).toBe(true);
      expect(result.details.audio_ignored_reason).toContain("Facebook Login");
      expect(axiosPost).toHaveBeenCalled();
      for (const [url, payload] of axiosPost.mock.calls) {
        expect(url).toStartWith("https://graph.instagram.com/");
        expect(payload).not.toHaveProperty("audio_configuration");
      }
    },
  );

  test.each([
    null,
    {},
    { audio_id: 123 },
    { audio_id: "" },
    { audio_id: "123", audio_volume: 101 },
  ])("rejects malformed audio configuration %j", async (audio) => {
    const result = await makeClient().post({
      postId: "post_1",
      account: makeAccount(),
      caption: "caption",
      media: [makeVideoMedium("media_1")],
      platformConfig: { audio_configuration: audio } as InstagramConfiguration,
    });
    expect(result.success).toBe(false);
    expect(axiosPost).not.toHaveBeenCalled();
  });
});

describe("InstagramPostClient AI content disclosure", () => {
  for (const connectionType of ["facebook", "instagram"]) {
    for (const format of ["image", "reel", "story", "carousel"]) {
      for (const flag of [true, false, undefined]) {
        test(`${connectionType} login ${format} forwards AI flag ${flag} only when provided`, async () => {
          const account = makeAccount();
          account.social_provider_metadata = {
            connection_type: connectionType,
          };
          const image: PostMedia = {
            id: "image_1",
            url: "https://cdn.example.com/photo.jpg",
            type: "image",
            skip_processing: true,
          };
          const media =
            format === "carousel"
              ? [image, makeVideoMedium("video_1")]
              : format === "image"
                ? [image]
                : [makeVideoMedium("video_1")];

          const result = await makeClient().post({
            postId: "post_1",
            account,
            caption: "caption",
            media,
            platformConfig: {
              ...(flag === undefined ? {} : { is_ai_generated: flag }),
              placement: format === "story" ? "stories" : undefined,
            },
          });

          expect(result.success).toBe(true);
          const containerCalls = axiosPost.mock.calls.filter(([url]) =>
            url.endsWith("/media"),
          );
          expect(containerCalls).toHaveLength(format === "carousel" ? 3 : 1);
          for (const [url, payload] of containerCalls) {
            expect(url).toContain(
              connectionType === "instagram"
                ? "graph.instagram.com"
                : "graph.facebook.com",
            );
            if (payload.is_carousel_item || flag === undefined) {
              expect(payload).not.toHaveProperty("is_ai_generated");
            } else {
              expect(payload.is_ai_generated).toBe(flag);
            }
          }
          const publishCall = axiosPost.mock.calls.find(([url]) =>
            url.endsWith("/media_publish"),
          );
          expect(publishCall?.[1]).not.toHaveProperty("is_ai_generated");
        });
      }
    }
  }
});

describe("InstagramPostClient error detail propagation", () => {
  test("posts a single video successfully (happy path)", async () => {
    const result = await publishSingle();

    expect(result.success).toBe(true);
    expect(result.provider_post_id).toBe("platform_post_1");
  });

  test("posts a carousel successfully (happy path)", async () => {
    const result = await publishCarousel();

    expect(result.success).toBe(true);
    expect(result.provider_post_id).toBe("platform_post_1");
  });

  test("a restricted carousel-item failure asks for reconnection and preserves structured details", async () => {
    createMediaBehaviors = [
      () => {
        throw makeGraphError({
          status: 400,
          message: "User access is restricted, please contact us",
          code: 200,
        });
      },
    ];

    const result = await publishCarousel();

    expect(result.success).toBe(false);
    expect(result.error_message).toBe(
      "Account needs to be reconnected: User access is restricted, please contact us",
    );
    expect(result.error_message).not.toContain(
      "Request failed with status code",
    );

    const errorDetails = result.details?.error;
    expect(errorDetails).toBeDefined();
    expect(errorDetails.error.code).toBe(200);
    expect(errorDetails.error.message).toBe(
      "User access is restricted, please contact us",
    );

    // Regression guard: a raw `Error`/`AxiosError` object serializes to `{}`
    // in jsonb because `message` is non-enumerable — this is what produced
    // `details: null`/`{}` before the fix even when something WAS captured.
    const roundTripped = JSON.parse(JSON.stringify(result.details));
    expect(roundTripped.error.error.code).toBe(200);

    // Non-retryable: only the first carousel item's container-create call
    // should have happened.
    expect(createMediaCallCount).toBe(1);
  });

  test("a carousel parent container failure (no retry loop) surfaces the platform error", async () => {
    carouselParentBehavior = () => {
      throw makeGraphError({
        status: 400,
        message: "Invalid parameter",
        code: 100,
      });
    };

    const result = await publishCarousel();

    expect(result.success).toBe(false);
    expect(result.error_message).toBe(
      "Failed to post to Instagram : Invalid parameter",
    );
    expect(result.details?.error?.error?.code).toBe(100);
  });

  test("a 401 during media creation returns the reconnect message with the real platform body in details", async () => {
    createMediaBehaviors = [
      () => {
        // Crafted to also match `#isNonRetryableError` (via "user access is
        // restricted") so this resolves in a single attempt instead of
        // exhausting the 30-attempt retry budget.
        throw makeGraphError({
          status: 401,
          message: "Error validating access token: user access is restricted",
          code: 190,
          error_subcode: 463,
        });
      },
    ];

    const result = await publishSingle();

    expect(result.success).toBe(false);
    expect(result.error_message).toBe(
      "Account needs to be reconnected: Error validating access token: user access is restricted",
    );

    const errorDetails = result.details?.error;
    expect(errorDetails.error.code).toBe(190);
    expect(errorDetails.error.error_subcode).toBe(463);

    const roundTripped = JSON.parse(JSON.stringify(result.details));
    expect(roundTripped.error.error.code).toBe(190);

    expect(createMediaCallCount).toBe(1);
  });

  test("a restricted publish failure asks for reconnection with the platform error", async () => {
    publishBehavior = () => {
      throw makeGraphError({
        status: 400,
        message: "User access is restricted, please contact us",
        code: 200,
      });
    };

    const result = await publishSingle();

    expect(result.success).toBe(false);
    expect(result.error_message).toBe(
      "Account needs to be reconnected: User access is restricted, please contact us",
    );
    expect(result.details?.error?.error?.code).toBe(200);
  });

  test("a media processing ERROR status surfaces Instagram's actual status text, not a generic 'Upload failed'", async () => {
    statusBehavior = () => ({
      data: {
        status_code: "ERROR",
        status: "Media processing failed: unsupported codec",
      },
    });

    const result = await publishSingle();

    expect(result.success).toBe(false);
    expect(result.error_message).toBe(
      "Failed to post to Instagram : Upload failed: Media processing failed: unsupported codec",
    );
    expect(result.details?.error?.status).toBe(
      "Media processing failed: unsupported codec",
    );
  });

  test("falls back to a generic 'Upload failed' message when Instagram's ERROR status carries no status text", async () => {
    statusBehavior = () => ({ data: { status_code: "ERROR" } });

    const result = await publishSingle();

    expect(result.success).toBe(false);
    expect(result.error_message).toBe(
      "Failed to post to Instagram : Upload failed",
    );
  });

  test("a 200-OK-with-error-body permalink fetch surfaces Instagram's structured error, not a flattened string", async () => {
    getPostUrlBehavior = () => ({
      data: {
        error: {
          message: "User access is restricted, please contact us",
          code: 200,
        },
      },
    });

    const result = await publishSingle();

    expect(result.success).toBe(false);
    expect(result.error_message).toBe(
      "Account needs to be reconnected: User access is restricted, please contact us",
    );

    const errorDetails = result.details?.error;
    expect(errorDetails).toBeDefined();
    expect(errorDetails.error.code).toBe(200);
    expect(errorDetails.error.message).toBe(
      "User access is restricted, please contact us",
    );

    // Regression guard: the old code threw a plain `new Error(string)` here,
    // which discarded the structured Graph API error body entirely.
    const roundTripped = JSON.parse(JSON.stringify(result.details));
    expect(roundTripped.error.error.code).toBe(200);
  });

  test("a 200-OK-with-error-body OAuthException (code 190) during carousel creation returns the reconnect message even with no HTTP 401", async () => {
    carouselParentBehavior = () => ({
      data: {
        error: {
          message: "Error validating access token: Session has expired",
          code: 190,
          type: "OAuthException",
        },
      },
    });

    const result = await publishCarousel();

    expect(result.success).toBe(false);
    // Regression guard: `wrapResponseDataError` call sites never attach an
    // HTTP status (the response is a 200 OK), so a check on `status === 401`
    // alone would miss this and fall through to the generic error message.
    expect(result.error_message).toBe(
      "Account needs to be reconnected: Error validating access token: Session has expired",
    );
    expect(result.details?.error?.error?.code).toBe(190);
  });
});
