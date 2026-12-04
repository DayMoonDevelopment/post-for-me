import { ApiProperty } from '@nestjs/swagger';

export class BlueskyStrongRefDto {
  @ApiProperty({
    description: 'DID-based AT-URI of an existing app.bsky.feed.post record.',
  })
  uri: string;

  @ApiProperty({
    description: 'CID of that exact post version (base32 CIDv1).',
  })
  cid: string;
}

export class BlueskyReplyDto {
  @ApiProperty({
    type: BlueskyStrongRefDto,
    description: 'Original root post of the thread.',
  })
  root: BlueskyStrongRefDto;

  @ApiProperty({
    type: BlueskyStrongRefDto,
    description:
      'Immediate parent post. For a reply to a root post, use the same reference for root and parent.',
  })
  parent: BlueskyStrongRefDto;
}

export class BlueskyExternalDto {
  @ApiProperty({
    description: 'HTTP(S) URL for the card. The page is not scraped.',
  })
  uri: string;

  @ApiProperty({ description: 'Explicit card title; may be empty.' })
  title: string;

  @ApiProperty({ description: 'Explicit card description; may be empty.' })
  description: string;

  @ApiProperty({
    required: false,
    description:
      'Public HTTP(S) JPEG, PNG or WebP thumbnail URL, at most 1,000,000 bytes. Download/upload errors fail publishing.',
  })
  thumb_url?: string;
}

export class BlueskyVideoCaptionDto {
  @ApiProperty({ description: 'BCP-47 caption language, e.g. en.' })
  lang: string;

  @ApiProperty({
    description:
      'Public HTTP(S) UTF-8 WebVTT file URL, at most 20,000 bytes. Uploaded as text/vtt.',
  })
  url: string;
}

export class BlueskyReplyRuleDto {
  @ApiProperty({ enum: ['mention', 'follower', 'following', 'list'] })
  type: 'mention' | 'follower' | 'following' | 'list';

  @ApiProperty({
    required: false,
    description:
      'Required for list rules: DID-based AT-URI of an app.bsky.graph.list record.',
  })
  list?: string;
}

export class BlueskyReplyControlsDto {
  @ApiProperty({
    type: [BlueskyReplyRuleDto],
    maxItems: 5,
    description:
      'Union of allowed reply audiences. Empty array disables replies. Omit reply_controls to allow everyone.',
  })
  allow: BlueskyReplyRuleDto[];
}

// Shared by platform and account documentation. Account overrides shallow-merge:
// every supplied array or nested object replaces the whole platform value.
export class BlueskyOptionsDto {
  @ApiProperty({
    required: false,
    type: [String],
    maxItems: 3,
    description:
      'Bluesky post text languages (BCP-47). Available with existing app-password login on all supported post types.',
  })
  langs?: string[];

  @ApiProperty({
    required: false,
    isArray: true,
    enum: ['porn', 'sexual', 'nudity', 'graphic-media'],
    description:
      'Bluesky self-label content warnings. Empty array sends no warnings.',
  })
  self_labels?: ('porn' | 'sexual' | 'nudity' | 'graphic-media')[];

  @ApiProperty({
    required: false,
    type: BlueskyReplyDto,
    description:
      'Bluesky reply references. Replaces the entire platform reply object in account overrides. Not compatible with reply_controls.',
  })
  reply?: BlueskyReplyDto;

  @ApiProperty({
    required: false,
    type: BlueskyStrongRefDto,
    description:
      'Bluesky quoted post. Supports text, images (up to 10), a single video or an explicit external card. Account overrides replace this entire object.',
  })
  quote?: BlueskyStrongRefDto;

  @ApiProperty({
    required: false,
    type: BlueskyExternalDto,
    description:
      'Bluesky explicit card; cannot be combined with uploaded media. May accompany a quote. Omit to retain caption-URL scraping for non-quote text posts. Account overrides replace this entire object.',
  })
  external?: BlueskyExternalDto;

  @ApiProperty({
    required: false,
    type: [BlueskyVideoCaptionDto],
    maxItems: 20,
    description:
      'Bluesky caption tracks: single-video posts only, including video quotes. Uses media.alt_text for video accessibility text. Requires an account eligible for the existing Bluesky video service (verified email and available upload quota). Account overrides replace all tracks.',
  })
  video_captions?: BlueskyVideoCaptionDto[];

  @ApiProperty({
    required: false,
    type: BlueskyReplyControlsDto,
    description:
      'Bluesky root-post reply controls (threadgate); unavailable on replies. Written atomically with the post using existing app-password repository access. Account overrides replace this entire object.',
  })
  reply_controls?: BlueskyReplyControlsDto;

  @ApiProperty({
    required: false,
    description:
      'Bluesky quote/embed permission (postgate). False disables embedding, true explicitly allows it; omission preserves the default. Uses existing app-password repository access, no new authorization.',
  })
  allow_quotes?: boolean;
}
