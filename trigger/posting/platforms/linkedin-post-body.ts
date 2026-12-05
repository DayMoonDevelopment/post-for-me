import type { LinkedinConfiguration, PostMedia } from "../post.types";

// Only stable organic creation fields documented by the 202611 Posts API.
// Do not pass configuration objects through: resource schemas include read-only fields.
export async function buildLinkedInPostBody({
  author,
  caption,
  media,
  config = {},
  upload,
}: {
  author: string;
  caption: string;
  media: PostMedia[];
  config?: LinkedinConfiguration;
  upload: (medium: PostMedia) => Promise<string>;
}) {
  const visibility = config.visibility ?? "PUBLIC";
  if (!["PUBLIC", "CONNECTIONS"].includes(visibility)) {
    throw new Error("LinkedIn visibility must be PUBLIC or CONNECTIONS");
  }
  if (
    visibility === "CONNECTIONS" &&
    author.startsWith("urn:li:organization:")
  ) {
    throw new Error(
      "LinkedIn CONNECTIONS visibility is only supported for member accounts",
    );
  }
  if (
    config.is_reshare_disabled_by_author != null &&
    typeof config.is_reshare_disabled_by_author !== "boolean"
  ) {
    throw new Error("LinkedIn is_reshare_disabled_by_author must be a boolean");
  }
  const modes = [
    config.reshare_post_id != null,
    config.poll != null,
    config.article != null,
  ].filter(Boolean).length;
  if (modes > 1 || (modes > 0 && media.length > 0)) {
    throw new Error(
      "LinkedIn reshares, polls, articles, and media are mutually exclusive",
    );
  }
  if (config.title != null && typeof config.title !== "string") {
    throw new Error("LinkedIn title must be a string");
  }
  if (
    config.title != null &&
    (media.length !== 1 ||
      !["document", "video", "image"].includes(media[0].type))
  ) {
    throw new Error(
      "LinkedIn title requires a single image, video, or document",
    );
  }
  if (
    media.some((m) => m.type === "document") &&
    (media.length !== 1 || media[0].type !== "document")
  ) {
    throw new Error(
      "LinkedIn document posts support exactly one PDF and no other media",
    );
  }
  if (
    media.some((m) => !["image", "video", "document"].includes(m.type)) ||
    (media.length > 1 && media.some((m) => m.type !== "image")) ||
    media.length > 20
  ) {
    throw new Error(
      "LinkedIn supports one video, one PDF, or 1–20 images (no mixed media)",
    );
  }
  for (const medium of media) {
    if (
      medium.alt_text != null &&
      (typeof medium.alt_text !== "string" || medium.alt_text.length > 4086)
    ) {
      throw new Error(
        "LinkedIn media alt_text must be a string of at most 4086 characters",
      );
    }
  }

  let content: Record<string, unknown> | undefined;
  let reshareContext: { parent: string } | undefined;
  let commentary = caption;
  if (config.reshare_post_id != null) {
    if (
      !/^(?:\d+|urn:li:(?:ugcPost|share):[^\s:]+)$/.test(config.reshare_post_id)
    ) {
      throw new Error(
        "LinkedIn reshare_post_id must be a numeric UGC id or share/ugcPost URN",
      );
    }
    reshareContext = {
      parent: config.reshare_post_id.startsWith("urn:")
        ? config.reshare_post_id
        : `urn:li:ugcPost:${config.reshare_post_id}`,
    };
  } else if (config.poll != null) {
    const poll = config.poll;
    if (
      typeof poll.question !== "string" ||
      !poll.question.trim() ||
      poll.question.length > 140 ||
      !Array.isArray(poll.options) ||
      poll.options.length < 2 ||
      poll.options.length > 4 ||
      poll.options.some(
        (option) =>
          typeof option !== "string" || !option.trim() || option.length > 30,
      ) ||
      !["ONE_DAY", "THREE_DAYS", "SEVEN_DAYS", "FOURTEEN_DAYS"].includes(
        poll.duration,
      )
    ) {
      throw new Error(
        "LinkedIn poll requires a 1–140 character question, 2–4 options of 1–30 characters, and a supported duration",
      );
    }
    content = {
      poll: {
        question: poll.question,
        options: poll.options.map((text) => ({ text })),
        settings: { duration: poll.duration },
      },
    };
  } else if (media.length) {
    const uploaded = [];
    for (const medium of media) {
      uploaded.push({
        id: await upload(medium),
        ...(medium.alt_text != null ? { altText: medium.alt_text } : {}),
      });
    }
    if (media.length > 1) {
      content = { multiImage: { images: uploaded } };
    } else {
      const document = media[0].type === "document";
      const title = document
        ? (config.title?.trim() || caption.trim() || "Document").slice(0, 200)
        : config.title;
      if (document) commentary = caption.trim() || title!;
      content = {
        media: { ...uploaded[0], ...(title != null ? { title } : {}) },
      };
    }
  } else {
    // Retain automatic first-link articles; REST does not scrape preview metadata.
    const firstUrl = caption.match(/(?:https?:\/\/|www\.)[^\s]+/)?.[0];
    const article =
      config.article ??
      (firstUrl
        ? {
            url: firstUrl.startsWith("www.") ? `https://${firstUrl}` : firstUrl,
          }
        : undefined);
    if (article) {
      for (const url of [article.url, article.thumbnail_url].filter(
        (value) => value !== undefined,
      )) {
        if (typeof url !== "string" || !/^https?:\/\//.test(url))
          throw new Error("LinkedIn article URLs must use http or https");
        try {
          new URL(url);
        } catch {
          throw new Error("LinkedIn article URL is invalid");
        }
      }
      if (!article.url) throw new Error("LinkedIn article.url is required");
      for (const value of [article.title, article.description]) {
        if (value != null && typeof value !== "string")
          throw new Error(
            "LinkedIn article title and description must be strings",
          );
      }
      const thumbnail = article.thumbnail_url
        ? await upload({
            id: "article-thumbnail",
            type: "image",
            url: article.thumbnail_url,
          })
        : undefined;
      content = {
        article: {
          source: article.url,
          ...(article.title != null ? { title: article.title } : {}),
          ...(article.description != null
            ? { description: article.description }
            : {}),
          ...(thumbnail ? { thumbnail } : {}),
        },
      };
    }
  }
  return {
    author,
    commentary,
    visibility,
    distribution: {
      feedDistribution: "MAIN_FEED",
      targetEntities: [],
      thirdPartyDistributionChannels: [],
    },
    lifecycleState: "PUBLISHED",
    isReshareDisabledByAuthor: config.is_reshare_disabled_by_author ?? false,
    ...(content ? { content } : {}),
    ...(reshareContext ? { reshareContext } : {}),
  };
}
