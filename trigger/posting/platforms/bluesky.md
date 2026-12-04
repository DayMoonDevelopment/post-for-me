# Bluesky publishing options

Verified against official documentation and stable lexicons on December 4, 2026.

All options use the existing **app-password session** and authenticated repository
writes. There are no new OAuth scopes, consent prompts, products or beta options.
Video uploads retain Bluesky's account eligibility and service quota requirements
(including verified email). Other options have no additional account entitlement.

Use `platform_configurations.bluesky` or an account's `configuration`:

```json
{
  "langs": ["en"],
  "tags": ["accessibility"],
  "self_labels": ["nudity"],
  "reply_controls": { "allow": [] },
  "allow_quotes": false
}
```

- `langs`: up to 3 BCP-47 language tags.
- `tags`: up to 8 additional hashtags, without `#`, each up to 64 graphemes /
  640 bytes. Existing detected rich-text facets are preserved.
- `self_labels`: `porn`, `sexual`, `nudity`, `graphic-media` content warnings.
- `reply`: `{ root: { uri, cid }, parent: { uri, cid } }`. Supply DID-based post
  AT-URIs and base32 CIDv1 values for the exact versions being referenced. A direct
  reply to a root uses that post as both root and parent.
- `quote`: `{ uri, cid }`, with the same reference requirements. May accompany
  images, a single video or an explicit external card. A bare quote does not
  implicitly scrape a URL from the caption.
- `external`: `{ uri, title, description, thumb_url? }`. Explicit HTTP(S) card
  metadata bypasses scraping. Empty titles/descriptions are preserved. Optional
  thumbnails must be public JPEG/PNG/WebP files, at most 1,000,000 bytes.
  Cannot coexist with uploaded post media; can coexist with a quote.
- `video_captions`: up to 20 `{ lang, url }` tracks, only for a single video
  (including video quotes). Public UTF-8 WebVTT files, at most 20,000 bytes each,
  uploaded to the authenticated PDS as `text/vtt` blobs. Explicit asset download
  or upload failures fail publishing rather than dropping the asset.
- `media[].alt_text` now also maps to video `alt`, including an explicit empty
  string. Image alt-text behavior is unchanged.
- `reply_controls`: root posts only. `{ allow: [] }` disables replies; otherwise
  up to 5 rules combine `mention`, `follower`, `following`, or `list` audiences.
  A list rule also requires `list`, a DID-based `app.bsky.graph.list` AT-URI.
- `allow_quotes`: `false` disables embedding; `true` explicitly allows it.
  Threadgate/postgate records share the new post's rkey and repository. A single
  `com.atproto.repo.applyWrites` atomically creates the post and requested gates.

Omitted options preserve previous behavior (including caption URL scraping for
ordinary text posts). Account overrides **shallow merge**: arrays and nested
objects replace the complete platform value, not individual members. Empty
arrays and explicit booleans are preserved; null and numeric boolean values are
invalid. Media is selected using the existing account → platform → post fallback.
Media-type combinations are checked by the worker after media processing has
identified the actual type: one video or up to 10 images, never mixed media.

## Gallery support

The official [v1.123 release announcement](https://bsky.app/profile/bsky.app/post/3mnslrkd6ok2g)
confirms general availability of 10 photos. We preserve `app.bsky.embed.images`
for 1–4 images and use `app.bsky.embed.gallery` for 5–10 images, including quotes.
Every gallery item includes alt text, blob and aspect ratio. More than 10 images
fail clearly; the schema's future-proof ceiling of 20 is **not** enabled.

## SDK migration

The publishing worker upgrades `@atproto/api` from 0.14.22 to the current published
0.33.0 (pinned), and adds matching `@atproto/common-web` for official TID generation.
The new SDK is ESM-only and requires Node 22 (already the Trigger runtime).
TypeScript uses ESNext/bundler resolution to match Trigger's bundling pipeline;
the removed private facet import is replaced with public SDK types. The API's
independent SDK dependency is unchanged: it handles app-password connections,
not publishing, and does not need the newer embed types.

Real-SDK mocked-HTTP tests validate authentication, record lexicons, atomic gate
writes, facet preservation, gallery/quote serialization and BlobRef transport
across child tasks. They do not publish to a live account.

Sources: [post](https://github.com/bluesky-social/bsky/blob/main/lexicons/app/bsky/feed/post.json),
[threadgate](https://github.com/bluesky-social/bsky/blob/main/lexicons/app/bsky/feed/threadgate.json),
[postgate](https://github.com/bluesky-social/bsky/blob/main/lexicons/app/bsky/feed/postgate.json),
[video](https://github.com/bluesky-social/bsky/blob/main/lexicons/app/bsky/embed/video.json),
[gallery](https://github.com/bluesky-social/bsky/blob/main/lexicons/app/bsky/embed/gallery.json),
[SDK changelog](https://github.com/bluesky-social/atproto/blob/main/packages/api/CHANGELOG.md).
