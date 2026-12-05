# LinkedIn organic publishing

Publishing and uploads use the versioned `/rest/posts`, `/rest/images`,
`/rest/videos`, and `/rest/documents` APIs. The API and worker default to
`202611`; `LINKEDIN_API_VERSION` overrides both (configure them together).

## Configuration

Use these fields in `platform_configurations.linkedin` or the LinkedIn account's
`account_configurations[].configuration`. Account overrides are shallow:
`article` and `poll` replace the **entire** platform-level object, not individual
nested fields. All controls work with existing member and organization logins;
no new OAuth scopes or consent are requested. Members require `w_member_social`.
Pages require `w_organization_social` and the existing authorized page role.

| Field                           | Behavior / restriction                                                                                                                                                                                                                                                                                        |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `visibility`                    | `PUBLIC` (default), or `CONNECTIONS` for members only. Organizations must use `PUBLIC`. No container/targeting or logged-in-only publishing.                                                                                                                                                                  |
| `is_reshare_disabled_by_author` | Boolean, default `false`. Explicit `false` is preserved. LinkedIn may impose other reshare restrictions.                                                                                                                                                                                                      |
| `reshare_post_id`               | Numeric UGC ID or full `urn:li:ugcPost:…` / `urn:li:share:…` URN. No media, article, or poll.                                                                                                                                                                                                                 |
| `title`                         | Title for one image, video, or PDF. Not for multi-image, article, poll, or reshare posts. PDF titles retain the 200-character limit and caption/`Document` fallback.                                                                                                                                          |
| `poll`                          | `{ question, options, duration }`. Question: 1–140 characters; 2–4 string choices, each 1–30 characters. Duration: `ONE_DAY`, `THREE_DAYS`, `SEVEN_DAYS`, or `FOURTEEN_DAYS`. Organic, single-vote only, voters visible to the author. No media, article, or reshare. Do not request sensitive personal data. |
| `article`                       | `{ url, title?, description?, thumbnail_url? }`. HTTP(S) source and thumbnail URLs. Thumbnail is uploaded as an image. No other media, poll, or reshare.                                                                                                                                                      |

Without explicit content or media, the first caption URL still creates an
article. **REST does not scrape previews**: supply article title, description,
and thumbnail explicitly when a predictable preview is needed.

Media supports one video, one PDF, or 1–20 images, in supplied order. Multiple
images are organic `multiImage`, not sponsored carousels. Mixed media and more
than 20 images fail before upload rather than silently dropping content.
Supplied `media[].alt_text` maps to `altText` (maximum 4,086 characters); captions
are never substituted for alt text. Video multipart uploads spool to temporary
disk (bounded at 500MB), upload exact inclusive byte ranges, retain ordered ETags,
and finalize before publishing. Temporary files are removed on success/failure.

Captions pass through as LinkedIn commentary, including documented mentions:
`Hello @[Acme](urn:li:organization:123)` or
`Hello @[Jane](urn:li:person:123)`. Callers supply known URNs. Organization labels
must match the full name exactly, case sensitively; member labels must match a
name component. No identity-discovery APIs or scopes are used.

## References and verification

Checked against the November 2026 official publishing documentation:

- [Posts and mentions](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api?view=li-lms-2026-11)
- [Polls](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/poll-post-api?view=li-lms-2026-11)
- [Images](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/images-api?view=li-lms-2026-11)
- [Videos](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/videos-api?view=li-lms-2026-11)
- [Multi-image](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/multiimage-post-api?view=li-lms-2026-11)
- [Versioning](https://learn.microsoft.com/en-us/linkedin/marketing/versioning?view=li-lms-2026-11)

Tests mock provider HTTP responses; they do not demonstrate live app entitlement
or actual LinkedIn processing. No advertising, drafts, beta options, targeting,
or additional identity/media-read permissions are introduced. Image uploads do
not poll `/rest/images`: member posting-only tokens cannot read that resource.
