import { describe, expect, mock, test } from "bun:test";
import type { LinkedinConfiguration, PostMedia } from "../../post.types";
import { resolvePlatformConfiguration } from "../../resolve-platform-configuration";
import { buildLinkedInPostBody } from "../linkedin-post-body";

const image: PostMedia = {
  id: "image",
  type: "image",
  url: "https://example.com/image.jpg",
};
const poll: NonNullable<LinkedinConfiguration["poll"]> = {
  question: "Which?",
  options: ["One", "Two"],
  duration: "ONE_DAY",
};
function build(
  config: LinkedinConfiguration = {},
  media: PostMedia[] = [],
  author = "urn:li:person:123",
) {
  const upload = mock(
    async (medium: PostMedia) => `urn:li:${medium.type}:${medium.id}`,
  );
  return {
    upload,
    result: buildLinkedInPostBody({
      author,
      caption: "Hello @[Acme](urn:li:organization:123)",
      media,
      config,
      upload,
    }),
  };
}

describe("LinkedIn organic post payload", () => {
  test("omitted controls preserve defaults and commentary mentions", async () => {
    expect(await build().result).toEqual({
      author: "urn:li:person:123",
      commentary: "Hello @[Acme](urn:li:organization:123)",
      visibility: "PUBLIC",
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: false,
      distribution: {
        feedDistribution: "MAIN_FEED",
        targetEntities: [],
        thirdPartyDistributionChannels: [],
      },
    });
  });
  test.each([true, false])(
    "maps explicit disable-reshare=%s",
    async (value) => {
      expect(
        await build({
          is_reshare_disabled_by_author: value,
          visibility: "CONNECTIONS",
        }).result,
      ).toMatchObject({
        visibility: "CONNECTIONS",
        isReshareDisabledByAuthor: value,
      });
    },
  );
  test("maps only writable poll fields", async () => {
    const { upload, result } = build({
      poll: {
        ...poll,
        uniqueVotersCount: 0,
        settings: { isVoterVisibleToAuthor: false },
      } as any,
    });
    expect((await result).content).toEqual({
      poll: {
        question: "Which?",
        options: [{ text: "One" }, { text: "Two" }],
        settings: { duration: "ONE_DAY" },
      },
    });
    expect(upload).not.toHaveBeenCalled();
  });
  test("explicit article preview uploads a thumbnail and ignores caption links", async () => {
    const { upload, result } = build({
      article: {
        url: "https://example.com/article",
        title: "Title",
        description: "Description",
        thumbnail_url: image.url,
      },
    });
    expect((await result).content).toEqual({
      article: {
        source: "https://example.com/article",
        title: "Title",
        description: "Description",
        thumbnail: "urn:li:image:article-thumbnail",
      },
    });
    expect(upload).toHaveBeenCalledWith({
      id: "article-thumbnail",
      type: "image",
      url: image.url,
    });
  });
  test("single image maps supplied alt text and title", async () => {
    expect(
      (
        await build({ title: "Image title" }, [
          { ...image, alt_text: "An image" },
        ]).result
      ).content,
    ).toEqual({
      media: {
        id: "urn:li:image:image",
        altText: "An image",
        title: "Image title",
      },
    });
    expect((await build({}, [image]).result).content).toEqual({
      media: { id: "urn:li:image:image" },
    });
  });
  test("empty alt text is not replaced with caption", async () => {
    expect(
      (await build({}, [{ ...image, alt_text: "" }]).result).content,
    ).toEqual({ media: { id: "urn:li:image:image", altText: "" } });
  });
  test.each(["urn:li:share:123", "urn:li:ugcPost:123", "123"])(
    "reshare %s",
    async (id) => {
      expect(
        (await build({ reshare_post_id: id }).result).reshareContext,
      ).toEqual({ parent: id === "123" ? "urn:li:ugcPost:123" : id });
    },
  );
  test("account overrides are shallow and preserve explicit false", async () => {
    const config = resolvePlatformConfiguration(
      {
        visibility: "CONNECTIONS",
        is_reshare_disabled_by_author: true,
        article: { url: "https://platform.example", title: "Platform" },
      },
      {
        is_reshare_disabled_by_author: false,
        article: { url: "https://account.example" },
      },
    ) as LinkedinConfiguration;
    expect(await build(config).result).toMatchObject({
      visibility: "CONNECTIONS",
      isReshareDisabledByAuthor: false,
      content: { article: { source: "https://account.example" } },
    });
    expect(config.article?.title).toBeUndefined();
    const replaced = resolvePlatformConfiguration(
      { poll },
      { poll: { ...poll, options: ["A", "B"], duration: "THREE_DAYS" } },
    ) as LinkedinConfiguration;
    expect((await build(replaced).result).content).toEqual({
      poll: {
        question: "Which?",
        options: [{ text: "A" }, { text: "B" }],
        settings: { duration: "THREE_DAYS" },
      },
    });
  });
  test.each([
    [{ visibility: "CONTAINER" }, []],
    [{ visibility: "LOGGED_IN" }, []],
    [{ is_reshare_disabled_by_author: 0 }, []],
    [{ reshare_post_id: "" }, []],
    [{ poll: { ...poll, duration: 0 } }, []],
    [{ poll: { ...poll, options: ["One"] } }, []],
    [{ poll: { ...poll, question: " " } }, []],
    [{ poll: { ...poll, options: ["One", "x".repeat(31)] } }, []],
    [{ article: { url: "javascript:alert(1)" } }, []],
    [{ article: {} }, []],
    [{ article: { url: "https://example.com", thumbnail_url: "" } }, []],
    [{ poll, article: { url: "https://example.com" } }, []],
    [{ poll }, [image]],
    [{ reshare_post_id: "123" }, [image]],
    [{ article: { url: "https://example.com" } }, [image]],
    [{}, Array.from({ length: 21 }, () => image)],
    [{ title: "Unsupported" }, [image, image]],
    [{}, [image, { ...image, type: "video" }]],
    [{}, [{ ...image, alt_text: "x".repeat(4087) }]],
  ] as [any, PostMedia[]][])(
    "rejects unsupported configuration %j before upload",
    async (config, media) => {
      const { result, upload } = build(config, media);
      await expect(result).rejects.toThrow("LinkedIn");
      expect(upload).not.toHaveBeenCalled();
    },
  );
  test("organization CONNECTIONS fails, member CONNECTIONS succeeds", async () => {
    await expect(
      build({ visibility: "CONNECTIONS" }, [], "urn:li:organization:123")
        .result,
    ).rejects.toThrow("member accounts");
    expect((await build({ visibility: "CONNECTIONS" }).result).visibility).toBe(
      "CONNECTIONS",
    );
  });
});
