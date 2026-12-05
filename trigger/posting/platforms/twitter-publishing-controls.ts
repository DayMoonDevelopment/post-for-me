import type { PostMedia, TwitterConfiguration } from "../post.types";

// Validate after account overrides are resolved, before uploading any media.
export function validateTwitterPublishingControls(
  config: TwitterConfiguration,
  media: PostMedia[],
) {
  const id = (value: unknown): value is string =>
    typeof value === "string" && /^[0-9]{1,19}$/.test(value);
  if (
    config.geo !== undefined &&
    (typeof config.geo?.place_id !== "string" || !config.geo.place_id.trim())
  ) {
    throw new Error("X geo.place_id must be a nonempty place ID");
  }
  for (const field of ["exclude_reply_user_ids", "tagged_user_ids"] as const) {
    const values = config[field];
    if (values !== undefined && (!Array.isArray(values) || !values.every(id))) {
      throw new Error(
        `X ${field} must be an array of numeric user IDs (1-19 digits)`,
      );
    }
  }
  if (
    config.exclude_reply_user_ids !== undefined &&
    !config.reply_to_tweet_id
  ) {
    throw new Error("X exclude_reply_user_ids requires reply_to_tweet_id");
  }
  if (config.tagged_user_ids !== undefined) {
    if (config.tagged_user_ids.length > 10) {
      throw new Error("X tagged_user_ids supports at most 10 users");
    }
    if (
      media.length === 0 ||
      media.length > 4 ||
      media.some(
        (medium) =>
          medium.type !== "image" || medium.stored?.contentType === "image/gif",
      ) ||
      config.poll ||
      config.quote_tweet_id
    ) {
      throw new Error(
        "X tagged_user_ids requires 1-4 photos, without a poll or quoted post; videos and GIFs are unsupported",
      );
    }
  }
  if (config.edit_options !== undefined) {
    if (!id(config.edit_options?.previous_post_id)) {
      throw new Error(
        "X edit_options.previous_post_id must be a numeric post ID (1-19 digits)",
      );
    }
    if (config.poll || config.community_id) {
      throw new Error("X edits cannot contain polls or community posts");
    }
  }
}
