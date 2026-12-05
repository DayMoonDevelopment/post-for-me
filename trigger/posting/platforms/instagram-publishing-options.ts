import type {
  InstagramConfiguration,
  PostMedia,
  SocialAccount,
} from "../post.types";

const optionFields = [
  "poll_attachment",
  "is_poll_duration_extended",
  "is_comment_prompt_used",
  "is_paid_partnership",
  "branded_content_sponsor_ids",
] as const;

export function isInstagramLogin(account: SocialAccount): boolean {
  return (
    account.social_provider_metadata?.connection_type === "instagram" ||
    !!account.access_token?.startsWith("IG")
  );
}

/** Validate the effective (shallow-merged) configuration before any uploads. */
export function buildInstagramPublishingOptions(
  config: InstagramConfiguration | undefined,
  account: SocialAccount,
  caption: string,
  media: PostMedia[],
): Pick<InstagramConfiguration, (typeof optionFields)[number]> {
  const options: Pick<InstagramConfiguration, (typeof optionFields)[number]> =
    {};
  if (!config || !optionFields.some((field) => config[field] !== undefined))
    return options;

  if (isInstagramLogin(account)) {
    throw new Error(
      "Instagram caption add-ons and partnership options require Facebook Login",
    );
  }
  if (
    !media.length ||
    media.some((item) => !["image", "video"].includes(item.type))
  ) {
    throw new Error(
      "Instagram caption add-ons and partnership options require image or video media",
    );
  }
  for (const field of [
    "is_poll_duration_extended",
    "is_comment_prompt_used",
    "is_paid_partnership",
  ] as const) {
    if (config[field] !== undefined) {
      if (typeof config[field] !== "boolean")
        throw new Error(`${field} must be a boolean`);
      options[field] = config[field];
    }
  }

  const poll = config.poll_attachment;
  if (poll !== undefined) {
    if (!poll || typeof poll !== "object" || Array.isArray(poll)) {
      throw new Error("poll_attachment must be an object");
    }
    const fields = ["option_a", "option_b", "option_c", "option_d"] as const;
    if (
      Object.keys(poll).some(
        (key) => !fields.includes(key as (typeof fields)[number]),
      )
    ) {
      throw new Error("poll_attachment accepts only option_a through option_d");
    }
    const normalized = {} as NonNullable<
      InstagramConfiguration["poll_attachment"]
    >;
    for (const field of fields) {
      if (
        field === "option_a" ||
        field === "option_b" ||
        poll[field] !== undefined
      ) {
        const value = poll[field];
        if (
          typeof value !== "string" ||
          !value.trim() ||
          [...value.trim()].length > 25
        ) {
          throw new Error(
            `poll_attachment.${field} must contain 1 to 25 characters`,
          );
        }
        normalized[field] = value.trim();
      }
    }
    if (
      normalized.option_d !== undefined &&
      normalized.option_c === undefined
    ) {
      throw new Error("poll_attachment.option_d requires option_c");
    }
    if ([...JSON.stringify(normalized)].length > 200) {
      throw new Error(
        "Serialized poll_attachment must be 200 characters or fewer",
      );
    }
    options.poll_attachment = normalized;
  }
  if (config.is_poll_duration_extended !== undefined && !poll) {
    throw new Error("is_poll_duration_extended requires poll_attachment");
  }
  if (poll && config.is_comment_prompt_used === true) {
    throw new Error(
      "poll_attachment and is_comment_prompt_used are mutually exclusive",
    );
  }
  const hasCaptionOptions =
    poll !== undefined ||
    config.is_comment_prompt_used !== undefined ||
    config.is_poll_duration_extended !== undefined;
  if (hasCaptionOptions && config.placement === "stories") {
    throw new Error("Instagram caption add-ons are not supported on Stories");
  }
  if ((poll || config.is_comment_prompt_used === true) && !caption.trim()) {
    throw new Error("Instagram caption add-ons require a non-empty caption");
  }

  const sponsors = config.branded_content_sponsor_ids;
  if (sponsors !== undefined) {
    if (
      !Array.isArray(sponsors) ||
      sponsors.length > 2 ||
      sponsors.some((id) => typeof id !== "string" || !/^[1-9]\d*$/.test(id)) ||
      new Set(sponsors).size !== sponsors.length
    ) {
      throw new Error(
        "branded_content_sponsor_ids must contain at most 2 unique Instagram user IDs as numeric strings",
      );
    }
    if (sponsors.includes(account.social_provider_user_id)) {
      throw new Error("An Instagram account cannot tag itself as a sponsor");
    }
    if (sponsors.length && config.is_paid_partnership === false) {
      throw new Error(
        "branded_content_sponsor_ids cannot be combined with is_paid_partnership=false",
      );
    }
    options.branded_content_sponsor_ids = [...sponsors];
  }
  return options;
}
