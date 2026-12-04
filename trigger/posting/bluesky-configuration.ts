// Vendored in api/src/social-posts/bluesky-configuration.ts. Keep validation in sync.
import { parseLanguage } from "@atproto/api";

export function validateBlueskyConfiguration(input: unknown): string[] {
  const errors: string[] = [];
  const object = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);
  if (!object(input)) return ["Bluesky configuration must be an object"];
  const http = (v: unknown) => {
    if (typeof v !== "string") return false;
    try {
      const url = new URL(v);
      return ["https:", "http:"].includes(url.protocol) && !!url.hostname;
    } catch {
      return false;
    }
  };
  const at = (v: unknown, collection: string) =>
    typeof v === "string" &&
    new RegExp(
      `^at://did:[a-z]+:[^/]+/${collection.replaceAll(".", "\\.")}/[^/?#]+$`,
    ).test(v);
  const strong = (v: unknown) =>
    object(v) &&
    at(v.uri, "app.bsky.feed.post") &&
    typeof v.cid === "string" &&
    /^b[a-z2-7]{20,}$/.test(v.cid);
  const language = (v: unknown) => {
    if (typeof v !== "string") return false;
    return parseLanguage(v) !== null;
  };
  const array = (key: string, max: number, valid: (v: unknown) => boolean) => {
    const value = input[key];
    if (
      value !== undefined &&
      (!Array.isArray(value) || value.length > max || !value.every(valid))
    ) {
      errors.push(
        `Bluesky ${key} must be an array of at most ${max} valid values`,
      );
    }
  };
  array("langs", 3, language);
  array("self_labels", 4, (v) =>
    ["porn", "sexual", "nudity", "graphic-media"].includes(v as string),
  );
  array(
    "tags",
    8,
    (v) =>
      typeof v === "string" &&
      v.length > 0 &&
      Buffer.byteLength(v) <= 640 &&
      Array.from(new Intl.Segmenter().segment(v)).length <= 64,
  );
  if (
    input.reply !== undefined &&
    (!object(input.reply) ||
      !strong(input.reply.root) ||
      !strong(input.reply.parent))
  ) {
    errors.push(
      "Bluesky reply requires root and parent post strong references (AT-URI and CID)",
    );
  }
  if (input.quote !== undefined && !strong(input.quote))
    errors.push(
      "Bluesky quote requires a post strong reference (AT-URI and CID)",
    );
  if (
    input.external !== undefined &&
    (!object(input.external) ||
      !http(input.external.uri) ||
      typeof input.external.title !== "string" ||
      typeof input.external.description !== "string" ||
      (input.external.thumb_url !== undefined &&
        !http(input.external.thumb_url)))
  ) {
    errors.push(
      "Bluesky external requires an HTTP(S) uri, title, description and optional HTTP(S) thumb_url",
    );
  }
  array(
    "video_captions",
    20,
    (v) => object(v) && language(v.lang) && http(v.url),
  );
  if (input.reply_controls !== undefined) {
    const controls = input.reply_controls;
    if (
      !object(controls) ||
      !Array.isArray(controls.allow) ||
      controls.allow.length > 5 ||
      !controls.allow.every(
        (v) =>
          object(v) &&
          (["mention", "follower", "following"].includes(v.type as string) ||
            (v.type === "list" && at(v.list, "app.bsky.graph.list"))),
      )
    ) {
      errors.push(
        "Bluesky reply_controls.allow requires at most 5 mention, follower, following or list rules",
      );
    }
    if (input.reply !== undefined)
      errors.push(
        "Bluesky reply_controls are supported only on root posts, not replies",
      );
  }
  if (
    input.allow_quotes !== undefined &&
    typeof input.allow_quotes !== "boolean"
  )
    errors.push("Bluesky allow_quotes must be a boolean");
  return errors;
}

export function validateBlueskyMedia(
  config: { external?: unknown; video_captions?: unknown },
  media: { type: string }[],
): string[] {
  const errors: string[] = [];
  const video = media.length === 1 && media[0].type === "video";
  if (media.length > 10) errors.push("Bluesky supports at most 10 images");
  if (media.some((m) => !["image", "video"].includes(m.type)))
    errors.push("Bluesky supports only images or a single video");
  if (media.some((m) => m.type === "video") && !video)
    errors.push("Bluesky videos cannot be mixed with other media");
  if (config.external !== undefined && media.length > 0)
    errors.push(
      "Bluesky external cards cannot be combined with uploaded media",
    );
  if (config.video_captions !== undefined && !video)
    errors.push("Bluesky video_captions require a single video");
  return errors;
}
