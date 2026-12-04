import type { PinterestConfiguration, PostMedia } from "../post.types";

// PinCreate (POST /v5/pins), not the read-only Pin resource schema.
export function validatePinterestConfiguration(
  config: PinterestConfiguration,
  media: PostMedia[],
): void {
  for (const field of ["board_section_id", "parent_pin_id"] as const) {
    if (
      config[field] !== undefined &&
      (typeof config[field] !== "string" || !/^\d+$/.test(config[field]))
    ) {
      throw new Error(`Pinterest ${field} must be a numeric ID string`);
    }
  }
  if (
    config.dominant_color !== undefined &&
    (typeof config.dominant_color !== "string" ||
      !/^#[\da-f]{6}$/i.test(config.dominant_color))
  ) {
    throw new Error(
      "Pinterest dominant_color must be a six-digit hex color, e.g. #6E7874",
    );
  }
  if (config.ai_disclosures !== undefined) {
    const values = config.ai_disclosures?.values;
    if (
      !Array.isArray(values) ||
      values.some(
        (value) => !["AI_MODIFIED", "SYNTHETIC_PERFORMER"].includes(value),
      )
    ) {
      throw new Error(
        "Pinterest ai_disclosures.values must contain only AI_MODIFIED or SYNTHETIC_PERFORMER",
      );
    }
  }
  if (config.media_source !== undefined) {
    if (config.media_source?.source_type !== "multiple_image_urls") {
      throw new Error(
        "Pinterest media_source.source_type must be multiple_image_urls",
      );
    }
    if (
      media.length < 2 ||
      media.length > 5 ||
      media.some((item) => item.type !== "image")
    ) {
      throw new Error(
        "Pinterest multiple_image_urls requires 2–5 images and no videos",
      );
    }
    const index = config.media_source.index;
    if (
      index !== undefined &&
      (!Number.isInteger(index) || index < 0 || index >= media.length)
    ) {
      throw new Error(
        "Pinterest media_source.index must be a zero-based index within the image list",
      );
    }
  }
}
