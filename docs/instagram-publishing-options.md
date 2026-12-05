# Instagram caption add-ons and partnerships

These options work with Instagram professional accounts connected through **Facebook Login**, using the integration's existing permissions. They are unavailable with Instagram Login, including legacy `IG` tokens. No scopes, discovery endpoints, beta options, or native Story stickers are added.

Use these fields in `platform_configurations.instagram` or an account's `configuration`. Account configuration is shallow-merged over platform configuration: a `poll_attachment` override replaces the **whole object**; sponsor arrays are also replaced. Validation uses the effective caption and media, before any upload. Invalid combinations fail the posting result rather than being silently ignored.

| Field | Behavior |
| --- | --- |
| `poll_attachment` | Feed photos, Reels, and carousel parents only. Required `option_a` and `option_b`; optional `option_c` and `option_d` (D requires C). Options are trimmed, 1–25 Unicode characters each; serialized JSON must be at most 200 characters. The non-empty caption is the question. |
| `is_poll_duration_extended` | Requires a poll even when false. True keeps voting open indefinitely; false uses Meta's three-day default. |
| `is_comment_prompt_used` | True uses the non-empty caption as a prompt. Cannot be enabled with a poll. Same supported media as caption polls, never Stories. |
| `is_paid_partnership` | Label-only publishing is supported. Explicit false is forwarded, but conflicts with non-empty sponsor IDs (Meta automatically enables the label for sponsors). |
| `branded_content_sponsor_ids` | At most two unique Instagram user IDs as numeric strings, supplied explicitly by the caller. `[]` clears inherited sponsors. Sponsors must be professional accounts, not the creator or blocked accounts. |

All fields are omitted from outgoing requests when omitted from the effective configuration; explicit false is retained. Options go on single-media creation or the carousel parent, not carousel children or `media_publish`. Meta can publish a post without attaching its requested add-on: when returned, `details.caption_add_on_attachment_status` exposes `POLL_CREATION_FAILURE` or `PROMPT_CREATION_FAILURE`; the already-published post remains successful.

Partnership publishing uses the documented `instagram_basic` permission path, not `instagram_branded_content_creator`. The creator must be eligible for branded content and have its tools enabled. Remixed and close-friends-only media are unsupported. A brand's approval can be pending; Meta checks eligibility and approval, which cannot be verified locally without additional access. This change does not perform sponsor discovery, approval, or ad-promotion permissioning.

`audio_configuration` is already mapped on single video Reel container creation for Facebook Login, preserving zero volumes. On unsupported media or login types, existing behavior ignores audio and reports `audio_ignored_reason`. Account overrides replace its whole object. A zero thumbnail offset is now also forwarded.

## Version review (December 5, 2026)

Retain Facebook Graph `v25.0` and Instagram Login `v23.0` defaults in the API, worker, and dashboard: Meta lists Graph support through July 29, 2028 and October 8, 2027, respectively. Avoid an unrelated upgrade to the latest version. The worker's retired `v20.0` OAuth fallback now follows its Facebook Graph version (`FACEBOOK_API_VERSION`, default `v25.0`). `FACEBOOK_OAUTH_API_VERSION` still explicitly overrides it. Existing environment overrides are preserved; deployment settings were not inspected and should not pin retired versions. Requested authorization scopes are unchanged.

## Official references

- [Media creation endpoint](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/media.md)
- [Caption add-ons](https://developers.facebook.com/documentation/instagram-platform/content-publishing/caption-add-ons.md)
- [Publishing and partnership restrictions](https://developers.facebook.com/documentation/instagram-platform/content-publishing.md)
- [Graph API supported versions](https://developers.facebook.com/docs/graph-api/changelog/versions/)
