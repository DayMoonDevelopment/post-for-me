import {
  ApiExtraModels,
  ApiProperty,
  getSchemaPath,
  IntersectionType,
} from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  Matches,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { SocialPostMediaDto } from './post-media.dto';
import { InstagramAudioConfigurationDto } from '../../instagram/dto/instagram-audio-configuration.dto';
import { TikTokBusinessMusicSoundInfoDto } from '../../tiktok-business/dto/tiktok-business-music-sound-info.dto';

export enum TiktokPrivacyStatus {
  PUBLIC = 'public',
  PRIVATE = 'private',
  FOLLOWERS = 'followers',
  FRIENDS = 'friends',
}

export type PlatformConfiguration =
  | PinterestConfigurationDto
  | InstagramConfigurationDto
  | TiktokConfigurationDto
  | TwitterConfigurationDto
  | YoutubeConfigurationDto
  | FacebookConfigurationDto
  | LinkedinConfigurationDto
  | BlueskyConfigurationDto
  | ThreadsConfigurationDto
  | TiktokBusinessConfigurationDto;

export class TwitterPollDto {
  @ApiProperty({
    description: 'Duration of the poll in minutes',
    required: true,
  })
  duration_minutes: number;

  @ApiProperty({
    description: 'The choices of the poll, requiring 2-4 options',
    required: true,
  })
  options: string[];

  @ApiProperty({
    description: 'Who can reply to the tweet',
    enum: ['following', 'mentionedUsers', 'subscribers', 'verified'],
    required: false,
  })
  reply_settings: string;
}

export class BaseConfigurationDto {
  @ApiProperty({
    description: 'Overrides the `caption` from the post',
    nullable: true,
    required: false,
  })
  caption?: string | null;

  @ApiProperty({
    description: 'Overrides the `media` from the post',
    type: SocialPostMediaDto,
    nullable: true,
    required: false,
    isArray: true,
  })
  media?: SocialPostMediaDto[];
}

export class PinterestConfigurationDto extends BaseConfigurationDto {
  @ApiProperty({
    description: 'Overrides the `title` from the post for Pinterest',
    nullable: true,
    required: false,
  })
  title?: string;

  @ApiProperty({
    description: 'Pinterest board IDs',
    type: Array,
    items: { type: 'string' },
    nullable: true,
    required: false,
  })
  board_ids?: string[];

  @ApiProperty({
    description: 'Pinterest post link',
    nullable: true,
    required: false,
  })
  link?: string;
}

export class InstagramConfigurationDto extends BaseConfigurationDto {
  @ApiProperty({
    description:
      'Selected audio for a single video Reel, Facebook Login only. Not supported for Instagram Login, photos, carousels, or Stories. Publishing integration follows in PFM-1291.',
    type: InstagramAudioConfigurationDto,
    required: false,
  })
  audio_configuration?: InstagramAudioConfigurationDto;

  @ApiProperty({
    description: 'Instagram post placement',
    enum: ['reels', 'stories', 'timeline'],
    nullable: true,
    required: false,
  })
  placement?: string;

  @ApiProperty({
    description: 'Instagram usernames to be tagged as a collaborator',
    type: Array,
    items: { type: 'string' },
    nullable: true,
    required: false,
  })
  collaborators?: string[];

  @ApiProperty({
    description: 'If false video posts will only be shown in the Reels tab',
    nullable: true,
    required: false,
    default: true,
  })
  share_to_feed?: boolean;

  @ApiProperty({
    description:
      'Page id with a location that you want to tag the image or video with',
    nullable: true,
    required: false,
  })
  location?: string;

  @ApiProperty({
    description:
      'Instagram trial reel type, when passed will be created as a trial reel. If manual the trial reel can be manually graduated in the native app. If perfomance the trial reel will be automatically graduated if the trial reel performs well.',
    enum: ['manual', 'performance'],
    nullable: true,
    required: false,
  })
  trial_reel_type?: string;

  @ApiProperty({
    description:
      'Display name for the audio track on Instagram Reels. Only honored on Reels uploads, and only when the audio is original (Meta silently ignores it on licensed/fingerprinted tracks).',
    nullable: true,
    required: false,
  })
  audio_name?: string;

  @ApiProperty({
    description: 'Flag content as AI generated on Instagram',
    nullable: true,
    required: false,
  })
  is_ai_generated?: boolean;
}

export class TiktokConfigurationDto extends BaseConfigurationDto {
  @ApiProperty({
    description: 'Overrides the `title` from the post',
    nullable: true,
    required: false,
  })
  title?: string;

  @ApiProperty({
    description:
      'Sets the privacy status for TikTok (public, private, followers, friends)',
    enum: TiktokPrivacyStatus,
    nullable: true,
    required: false,
    default: TiktokPrivacyStatus.PUBLIC,
  })
  @IsEnum(TiktokPrivacyStatus)
  @IsOptional()
  privacy_status?: string;

  @ApiProperty({
    description: 'Allow comments on TikTok',
    nullable: true,
    required: false,
    default: true,
  })
  allow_comment?: boolean;

  @ApiProperty({
    description: 'Allow duets on TikTok',
    nullable: true,
    required: false,
    default: true,
  })
  allow_duet?: boolean;

  @ApiProperty({
    description: 'Allow stitch on TikTok',
    nullable: true,
    required: false,
    default: true,
  })
  allow_stitch?: boolean;

  @ApiProperty({
    description: 'Disclose your brand on TikTok',
    nullable: true,
    required: false,
    default: false,
  })
  disclose_your_brand?: boolean;

  @ApiProperty({
    description: 'Disclose branded content on TikTok',
    nullable: true,
    required: false,
    default: false,
  })
  disclose_branded_content?: boolean;

  @ApiProperty({
    description: 'Flag content as AI generated on TikTok',
    nullable: true,
    required: false,
    default: false,
  })
  is_ai_generated?: boolean;

  @ApiProperty({
    description:
      'Will create a draft upload to TikTok, posting will need to be completed from within the app',
    nullable: true,
    required: false,
    default: false,
  })
  is_draft?: boolean;

  @ApiProperty({
    description: 'Will automatically add music to photo posts',
    nullable: true,
    required: false,
    default: true,
  })
  auto_add_music?: boolean;
}

export class TiktokBusinessConfigurationDto extends BaseConfigurationDto {
  @ApiProperty({
    description:
      'Selected music for a TikTok Business video or photo post. Mapped to post_info.music_sound_info. Videos use a song_clip_id with music_sound_volume defaulting to 50; photos use the commercial music library track ID only. Audio is ignored for drafts or unsupported media. Not supported for regular TikTok.',
    type: TikTokBusinessMusicSoundInfoDto,
    required: false,
  })
  music_sound_info?: TikTokBusinessMusicSoundInfoDto;

  @ApiProperty({
    description: 'Overrides the `title` from the post',
    nullable: true,
    required: false,
  })
  title?: string;

  @ApiProperty({
    description:
      'Sets the privacy status for TikTok (public, private, followers, friends)',
    enum: TiktokPrivacyStatus,
    nullable: true,
    required: false,
    default: TiktokPrivacyStatus.PUBLIC,
  })
  @IsEnum(TiktokPrivacyStatus)
  @IsOptional()
  privacy_status?: string;

  @ApiProperty({
    description: 'Allow comments on TikTok',
    nullable: true,
    required: false,
    default: true,
  })
  allow_comment?: boolean;

  @ApiProperty({
    description: 'Allow duets on TikTok',
    nullable: true,
    required: false,
    default: true,
  })
  allow_duet?: boolean;

  @ApiProperty({
    description: 'Allow stitch on TikTok',
    nullable: true,
    required: false,
    default: true,
  })
  allow_stitch?: boolean;

  @ApiProperty({
    description: 'Disclose your brand on TikTok',
    nullable: true,
    required: false,
    default: false,
  })
  disclose_your_brand?: boolean;

  @ApiProperty({
    description: 'Disclose branded content on TikTok',
    nullable: true,
    required: false,
    default: false,
  })
  disclose_branded_content?: boolean;
}

export class TwitterConfigurationDto extends BaseConfigurationDto {
  @ApiProperty({
    description: 'Disclose that the X post contains AI-generated media.',
    required: false,
    nullable: false,
    type: Boolean,
  })
  @IsOptional()
  made_with_ai?: boolean;

  @ApiProperty({
    description: 'Disclose that the X post is a paid partnership.',
    required: false,
    nullable: false,
    type: Boolean,
  })
  @IsOptional()
  paid_partnership?: boolean;

  @ApiProperty({
    description: 'Poll options for the tweet',
    required: false,
    nullable: false,
    type: TwitterPollDto,
  })
  poll?: TwitterPollDto;

  @ApiProperty({
    description: 'Id of the community to post to',
    required: false,
    nullable: false,
  })
  community_id?: string;

  @ApiProperty({
    description: 'Id of the tweet you want to quote',
    required: false,
    nullable: false,
  })
  quote_tweet_id?: string;

  @ApiProperty({
    description:
      'ID of an existing X post to reply to. Omit to publish a standalone post. This sets the reply target, not who can reply (reply_settings).',
    required: false,
    nullable: false,
  })
  reply_to_tweet_id?: string;

  @ApiProperty({
    description: 'Who can reply to the tweet',
    enum: ['following', 'mentionedUsers', 'subscribers', 'verified'],
    required: false,
    nullable: true,
  })
  reply_settings?: string;
}

export class YoutubeLocalizationDto {
  @ApiProperty({
    description: 'Localized title for the video',
    required: false,
    nullable: true,
  })
  title?: string;

  @ApiProperty({
    description:
      'Localized description for the video. Maximum 5,000 bytes (UTF-8); longer values are truncated.',
    required: false,
    nullable: true,
  })
  description?: string;
}

export class YoutubeConfigurationDto extends BaseConfigurationDto {
  @ApiProperty({
    description: 'Overrides the `title` from the post (maps to snippet.title)',
    nullable: true,
    required: false,
  })
  title?: string;

  @ApiProperty({
    description:
      'Description for the YouTube video (maps to snippet.description). Falls back to the post caption when not provided. Maximum 5,000 bytes (UTF-8); longer values are truncated.',
    nullable: true,
    required: false,
  })
  description?: string;

  @ApiProperty({
    description: 'YouTube video tags (maps to snippet.tags)',
    type: Array,
    items: { type: 'string' },
    nullable: true,
    required: false,
  })
  tags?: string[];

  @ApiProperty({
    description:
      'YouTube video category id (maps to snippet.categoryId; see YouTube Data API videoCategories.list)',
    nullable: true,
    required: false,
  })
  category_id?: string;

  @ApiProperty({
    description:
      'Default language of the video (BCP-47 language tag, e.g. "en"). Maps to snippet.defaultLanguage.',
    nullable: true,
    required: false,
  })
  default_language?: string;

  @ApiProperty({
    description:
      'Per-language localizations for the video title and description. Keys are BCP-47 language tags (e.g. "fr", "es"). Maps to localizations on the YouTube Data API videos resource.',
    type: 'object',
    additionalProperties: {
      type: 'object',
      properties: {
        title: { type: 'string', nullable: true },
        description: { type: 'string', nullable: true },
      },
    },
    nullable: true,
  })
  localizations?: Record<string, YoutubeLocalizationDto>;

  @ApiProperty({
    description:
      'Sets the privacy status of the video (maps to status.privacyStatus), will default to public',
    nullable: true,
    required: false,
    enum: ['public', 'private', 'unlisted'],
    default: 'public',
  })
  privacy_status?: string;

  @ApiProperty({
    description:
      'If true the video can be embedded on other websites (maps to status.embeddable). Defaults to true.',
    nullable: true,
    required: false,
    default: true,
  })
  embeddable?: boolean;

  @ApiProperty({
    description:
      'The video\'s license (maps to status.license). "youtube" is the standard YouTube license; "creativeCommon" is Creative Commons.',
    nullable: true,
    required: false,
    enum: ['youtube', 'creativeCommon'],
    default: 'youtube',
  })
  license?: string;

  @ApiProperty({
    description:
      'If true, the extended video statistics are publicly viewable (maps to status.publicStatsViewable). Defaults to true.',
    nullable: true,
    required: false,
    default: true,
  })
  public_stats_viewable?: boolean;

  @ApiProperty({
    description:
      'ISO 8601 datetime in UTC at which the video should be published. Only honoured when privacy_status is "private" (maps to status.publishAt).',
    nullable: true,
    required: false,
  })
  publish_at?: string;

  @ApiProperty({
    description:
      'If true will notify YouTube the video is intended for kids (maps to status.selfDeclaredMadeForKids), defaults to false',
    nullable: true,
    required: false,
    default: false,
  })
  made_for_kids?: boolean;

  @ApiProperty({
    description:
      'If true, marks the video as containing altered or synthetic content per YouTube\'s disclosure policy (maps to status.containsSyntheticMedia). YouTube adds a "How this content was made" label to the description automatically.',
    nullable: true,
    required: false,
  })
  contains_synthetic_media?: boolean;

  @ApiProperty({
    description:
      'Whether the YouTube video contains paid product placement, sponsorships, or endorsements (maps to paidProductPlacementDetails.hasPaidProductPlacement). If omitted, YouTube defaults to false.',
    nullable: true,
    required: false,
  })
  has_paid_product_placement?: boolean;

  @ApiProperty({
    description:
      'ISO 8601 date (YYYY-MM-DD) or UTC datetime when the video was recorded (maps to recordingDetails.recordingDate).',
    nullable: true,
    required: false,
  })
  recording_date?: string;
}

export class FacebookConfigurationDto extends BaseConfigurationDto {
  @ApiProperty({
    description:
      'Disclose AI-generated or AI-edited content on Facebook Reels and video Stories. Only applies to a single video with placement "reels" or "stories". Ignored for timeline videos, photos, photo Stories, carousels, and text posts. If omitted, no disclosure parameter is sent; Meta defaults to false.',
    nullable: true,
    required: false,
    default: false,
  })
  is_ai_generated?: boolean;

  @ApiProperty({
    description: 'Facebook post placement',
    enum: ['reels', 'stories', 'timeline'],
    nullable: true,
    required: false,
  })
  placement?: string;

  @ApiProperty({
    description:
      'Page id with a location that you want to tag the image or video with',
    nullable: true,
    required: false,
  })
  location?: string;

  @ApiProperty({
    description: 'List of page ids to invite as collaborators for a Video Reel',
    nullable: true,
    required: false,
    isArray: true,
  })
  collaborators?: string[];

  @ApiProperty({
    description:
      'If true, include the caption on each image in a carousel upload; if false, only include it on the final carousel post',
    nullable: true,
    required: false,
    default: true,
  })
  set_caption_for_each_image?: boolean;
}

export class LinkedinPollDto {
  @ApiProperty({
    description:
      'Organic single-vote poll question (1–140 characters). Do not request sensitive personal data.',
    maxLength: 140,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(140)
  @Matches(/\S/)
  question: string;

  @ApiProperty({
    description: '2–4 choices, each 1–30 characters.',
    type: [String],
    minItems: 2,
    maxItems: 4,
  })
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(4)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(30, { each: true })
  @Matches(/\S/, { each: true })
  options: string[];

  @ApiProperty({
    enum: ['ONE_DAY', 'THREE_DAYS', 'SEVEN_DAYS', 'FOURTEEN_DAYS'],
  })
  @IsIn(['ONE_DAY', 'THREE_DAYS', 'SEVEN_DAYS', 'FOURTEEN_DAYS'])
  duration: 'ONE_DAY' | 'THREE_DAYS' | 'SEVEN_DAYS' | 'FOURTEEN_DAYS';
}

export class LinkedinArticleDto {
  @ApiProperty({
    description:
      'Article source URL (http/https). LinkedIn does not scrape preview metadata.',
  })
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  url: string;

  @ApiProperty({
    description: 'Explicit article preview title.',
    required: false,
  })
  @IsOptional()
  @IsString()
  title?: string;

  @ApiProperty({
    description: 'Explicit article preview description.',
    required: false,
  })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiProperty({
    description:
      'Public image URL uploaded with the Images API as the article thumbnail.',
    required: false,
  })
  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  thumbnail_url?: string;
}

export class LinkedinControlsDto {
  @ApiProperty({
    description:
      'LinkedIn visibility. PUBLIC for members and organizations; CONNECTIONS for members only. No container or logged-in-only publishing.',
    enum: ['PUBLIC', 'CONNECTIONS'],
    default: 'PUBLIC',
    required: false,
  })
  @IsOptional()
  @IsIn(['PUBLIC', 'CONNECTIONS'])
  visibility?: 'PUBLIC' | 'CONNECTIONS';

  @ApiProperty({
    description:
      'Disable resharing of this LinkedIn post. Supported for members and organizations with existing posting permissions.',
    default: false,
    required: false,
  })
  @IsOptional()
  @IsBoolean()
  is_reshare_disabled_by_author?: boolean;

  @ApiProperty({
    description:
      'LinkedIn organic article. Mutually exclusive with poll, reshare, and media. Account overrides replace this entire object. Requires only existing member/organization posting permission.',
    type: LinkedinArticleDto,
    required: false,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => LinkedinArticleDto)
  article?: LinkedinArticleDto;
}

export class LinkedinConfigurationDto extends IntersectionType(
  BaseConfigurationDto,
  LinkedinControlsDto,
) {
  @ApiProperty({
    description:
      'LinkedIn caption override. Supports @[Exact Name](urn:li:organization:123) and @[Name](urn:li:person:123) mentions using caller-supplied URNs; no identity lookup. Organization names must match exactly (case sensitive).',
    required: false,
    nullable: true,
  })
  declare caption?: string | null;

  @ApiProperty({
    description:
      'Stable organic single-vote poll for member or organization accounts with existing posting permissions. Mutually exclusive with article, reshare, and media. Account overrides replace the whole poll object; multi-vote and anonymous-voter settings are not supported.',
    type: LinkedinPollDto,
    required: false,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => LinkedinPollDto)
  poll?: LinkedinPollDto;

  @ApiProperty({
    description:
      'Title for a single LinkedIn image, video, or PDF. PDF titles are limited to 200 characters; omitted or blank PDF titles use the trimmed caption or "Document". Not supported with multi-image posts, articles, polls, or reshares.',
    nullable: true,
    required: false,
  })
  title?: string;

  @ApiProperty({
    description:
      'LinkedIn numeric UGC post id or full share/ugcPost URN to reshare. Caption is the commentary. Cannot be combined with media, article, or poll.',
    nullable: true,
    required: false,
  })
  reshare_post_id?: string;
}

export class BlueskyConfigurationDto extends BaseConfigurationDto {}

export class ThreadsConfigurationDto extends BaseConfigurationDto {
  @ApiProperty({
    description: 'Threads post placement',
    enum: ['reels', 'timeline'],
    nullable: true,
    required: false,
  })
  placement?: string;
}

// DTO's
export class PlatformConfigurationsDto {
  @ApiProperty({
    description: 'Pinterest configuration',
    type: PinterestConfigurationDto,
    required: false,
    nullable: true,
  })
  pinterest?: PinterestConfigurationDto;

  @ApiProperty({
    description: 'Instagram configuration',
    type: InstagramConfigurationDto,
    required: false,
    nullable: true,
  })
  instagram?: InstagramConfigurationDto;

  @ApiProperty({
    description: 'TikTok configuration',
    type: TiktokConfigurationDto,
    required: false,
    nullable: true,
  })
  tiktok?: TiktokConfigurationDto;

  @ApiProperty({
    description: 'Twitter configuration',
    type: TwitterConfigurationDto,
    required: false,
    nullable: true,
  })
  x?: TwitterConfigurationDto;

  @ApiProperty({
    description: 'YouTube configuration',
    type: YoutubeConfigurationDto,
    required: false,
    nullable: true,
  })
  youtube?: YoutubeConfigurationDto;

  @ApiProperty({
    description: 'Facebook configuration',
    type: FacebookConfigurationDto,
    required: false,
    nullable: true,
  })
  facebook?: FacebookConfigurationDto;

  @ApiProperty({
    description: 'LinkedIn configuration',
    type: LinkedinConfigurationDto,
    required: false,
    nullable: true,
  })
  linkedin?: LinkedinConfigurationDto;

  @ApiProperty({
    description: 'Bluesky configuration',
    type: BlueskyConfigurationDto,
    required: false,
    nullable: true,
  })
  bluesky?: BlueskyConfigurationDto;

  @ApiProperty({
    description: 'Threads configuration',
    type: ThreadsConfigurationDto,
    required: false,
    nullable: true,
  })
  threads?: ThreadsConfigurationDto;

  @ApiProperty({
    description: 'TikTok Business configuration',
    type: TiktokBusinessConfigurationDto,
    required: false,
    nullable: true,
  })
  tiktok_business?: TiktokBusinessConfigurationDto;
}
//

@ApiExtraModels(TwitterPollDto, LinkedinPollDto)
export class AccountConfigurationDetailsDto extends LinkedinControlsDto {
  @ApiProperty({
    description: 'Disclose that the X post contains AI-generated media.',
    required: false,
    nullable: false,
    type: Boolean,
  })
  @IsOptional()
  made_with_ai?: boolean;

  @ApiProperty({
    description: 'Disclose that the X post is a paid partnership.',
    required: false,
    nullable: false,
    type: Boolean,
  })
  @IsOptional()
  paid_partnership?: boolean;

  @ApiProperty({
    description:
      'Account override for Instagram selected audio. Single video Reels with Facebook Login only; replaces the entire platform audio_configuration object.',
    type: InstagramAudioConfigurationDto,
    required: false,
  })
  audio_configuration?: InstagramAudioConfigurationDto;

  @ApiProperty({
    description:
      'Account override for TikTok Business selected music on video or photo posts; replaces the entire platform music_sound_info object.',
    type: TikTokBusinessMusicSoundInfoDto,
    required: false,
  })
  music_sound_info?: TikTokBusinessMusicSoundInfoDto;

  @ApiProperty({
    description: 'Overrides the `caption` from the post',
    nullable: true,
    required: false,
  })
  caption?: string | null;

  @ApiProperty({
    description: 'Overrides the `media` from the post',
    type: SocialPostMediaDto,
    nullable: true,
    required: false,
    isArray: true,
  })
  media?: SocialPostMediaDto[];

  @ApiProperty({
    description: 'Pinterest board IDs',
    type: Array,
    items: { type: 'string' },
    nullable: true,
    required: false,
  })
  board_ids?: string[];

  @ApiProperty({
    description: 'Pinterest post link',
    nullable: true,
    required: false,
  })
  link?: string;

  @ApiProperty({
    description: 'Post placement for Facebook/Instagram/Threads',
    enum: ['reels', 'timeline', 'stories'],
    nullable: true,
    required: false,
  })
  placement?: 'reels' | 'timeline' | 'stories';

  @ApiProperty({
    description:
      'Overrides the `title` from the post (Pinterest, TikTok, YouTube)',
    nullable: true,
    required: false,
  })
  title?: string;

  @ApiProperty({
    description:
      'Sets the privacy status for TikTok (public, private, followers, friends), or YouTube (private, public, unlisted)',
    nullable: true,
    required: false,
    enum: ['public', 'private', 'unlisted', 'followers', 'friends'],
    default: 'public',
  })
  privacy_status?: string;

  @ApiProperty({
    description:
      'If true will notify YouTube the video is intended for kids, defaults to false',
    nullable: true,
    required: false,
    default: false,
  })
  made_for_kids?: boolean;

  @ApiProperty({
    description:
      'If true, marks the YouTube video as containing altered or synthetic content per YouTube\'s disclosure policy. Sets status.containsSyntheticMedia on the videos.insert call; YouTube adds a "How this content was made" label to the description automatically.',
    nullable: true,
    required: false,
  })
  contains_synthetic_media?: boolean;

  @ApiProperty({
    description:
      'Whether the YouTube video contains paid product placement, sponsorships, or endorsements (maps to paidProductPlacementDetails.hasPaidProductPlacement). If omitted, YouTube defaults to false.',
    nullable: true,
    required: false,
  })
  has_paid_product_placement?: boolean;

  @ApiProperty({
    description: 'YouTube video tags',
    type: Array,
    items: { type: 'string' },
    nullable: true,
    required: false,
  })
  tags?: string[];

  @ApiProperty({
    description:
      'YouTube video category id (maps to snippet.categoryId; see YouTube Data API videoCategories.list)',
    nullable: true,
    required: false,
  })
  category_id?: string;

  @ApiProperty({
    description:
      'Default language of the video (BCP-47 language tag, e.g. "en"). Maps to snippet.defaultLanguage.',
    nullable: true,
    required: false,
  })
  default_language?: string;

  @ApiProperty({
    description:
      'Per-language localizations for the video title and description. Keys are BCP-47 language tags (e.g. "fr", "es"). Maps to localizations on the YouTube Data API videos resource.',
    type: 'object',
    additionalProperties: {
      type: 'object',
      properties: {
        title: { type: 'string', nullable: true },
        description: { type: 'string', nullable: true },
      },
    },
    nullable: true,
  })
  localizations?: Record<string, YoutubeLocalizationDto>;

  @ApiProperty({
    description:
      'If true the video can be embedded on other websites (maps to status.embeddable). Defaults to true.',
    nullable: true,
    required: false,
    default: true,
  })
  embeddable?: boolean;

  @ApiProperty({
    description:
      'The video\'s license (maps to status.license). "youtube" is the standard YouTube license; "creativeCommon" is Creative Commons.',
    nullable: true,
    required: false,
    enum: ['youtube', 'creativeCommon'],
    default: 'youtube',
  })
  license?: string;

  @ApiProperty({
    description:
      'If true, the extended video statistics are publicly viewable (maps to status.publicStatsViewable). Defaults to true.',
    nullable: true,
    required: false,
    default: true,
  })
  public_stats_viewable?: boolean;

  @ApiProperty({
    description:
      'ISO 8601 datetime in UTC at which the video should be published. Only honoured when privacy_status is "private" (maps to status.publishAt).',
    nullable: true,
    required: false,
  })
  publish_at?: string;

  @ApiProperty({
    description:
      'ISO 8601 date (YYYY-MM-DD) or UTC datetime when the video was recorded (maps to recordingDetails.recordingDate).',
    nullable: true,
    required: false,
  })
  recording_date?: string;

  @ApiProperty({
    description: 'Allow comments on TikTok',
    nullable: true,
    required: false,
    default: true,
  })
  allow_comment?: boolean;

  @ApiProperty({
    description: 'Allow duets on TikTok',
    nullable: true,
    required: false,
    default: true,
  })
  allow_duet?: boolean;

  @ApiProperty({
    description: 'Allow stitch on TikTok',
    nullable: true,
    required: false,
    default: true,
  })
  allow_stitch?: boolean;

  @ApiProperty({
    description: 'Disclose your brand on TikTok',
    nullable: true,
    required: false,
    default: true,
  })
  disclose_your_brand?: boolean;

  @ApiProperty({
    description: 'Disclose branded content on TikTok',
    nullable: true,
    required: false,
    default: true,
  })
  disclose_branded_content?: boolean;

  @ApiProperty({
    description:
      'Will create a draft upload to TikTok, posting will need to be completed from within the app',
    nullable: true,
    required: false,
    default: false,
  })
  is_draft?: boolean;

  @ApiProperty({
    description:
      'Flag content as AI generated on TikTok or Instagram, or disclose AI-generated or AI-edited content on Facebook Reels and video Stories. For Facebook, only applies to a single video with placement "reels" or "stories"; ignored for other post types.',
    nullable: true,
    required: false,
    default: false,
  })
  is_ai_generated?: boolean;

  @ApiProperty({
    description: 'Will automatically add music to photo posts on TikTok',
    nullable: true,
    required: false,
    default: true,
  })
  auto_add_music?: boolean;

  @ApiProperty({
    description:
      'Poll for X or LinkedIn. LinkedIn uses question, options, and duration; replaces the entire platform poll object. Cannot be combined with LinkedIn media, article, or reshare.',
    required: false,
    nullable: false,
    oneOf: [
      { $ref: getSchemaPath(TwitterPollDto) },
      { $ref: getSchemaPath(LinkedinPollDto) },
    ],
  })
  poll?: TwitterPollDto | LinkedinPollDto;

  @ApiProperty({
    description: 'Id of the twitter community to post to',
    required: false,
    nullable: false,
  })
  community_id?: string;

  @ApiProperty({
    description: 'Id of the tweet you want to quote',
    required: false,
    nullable: false,
  })
  quote_tweet_id?: string;

  @ApiProperty({
    description:
      'ID of an existing X post to reply to. Omit to publish a standalone post. This sets the reply target, not who can reply (reply_settings).',
    required: false,
    nullable: false,
  })
  reply_to_tweet_id?: string;

  @ApiProperty({
    description: 'Who can reply to the tweet',
    enum: ['following', 'mentionedUsers', 'subscribers', 'verified'],
    required: false,
    nullable: true,
  })
  reply_settings?: string;

  @ApiProperty({
    description:
      'Page id with a location that you want to tag the image or video with (Instagram and Facebook)',
    nullable: true,
    required: false,
  })
  location?: string;

  @ApiProperty({
    description:
      'List of page ids or users to invite as collaborators for a Video Reel (Instagram and Facebook)',
    nullable: true,
    required: false,
    isArray: true,
  })
  collaborators?: string[];

  @ApiProperty({
    description:
      'If false Instagram video posts will only be shown in the Reels tab',
    nullable: true,
    required: false,
    default: true,
  })
  share_to_feed?: boolean;

  @ApiProperty({
    description:
      'Instagram trial reel type, when passed will be created as a trial reel. If manual the trial reel can be manually graduated in the native app. If perfomance the trial reel will be automatically graduated if the trial reel performs well.',
    enum: ['manual', 'performance'],
    nullable: true,
    required: false,
  })
  trial_reel_type?: string;

  @ApiProperty({
    description:
      'Display name for the audio track on Instagram Reels. Only honored on Reels uploads, and only when the audio is original (Meta silently ignores it on licensed/fingerprinted tracks).',
    nullable: true,
    required: false,
  })
  audio_name?: string;

  @ApiProperty({
    description:
      'If true, include the caption on each image in a Facebook carousel upload; if false, only include it on the final carousel post',
    nullable: true,
    required: false,
    default: true,
  })
  set_caption_for_each_image?: boolean;

  @ApiProperty({
    description:
      'LinkedIn numeric UGC post id or full share/ugcPost URN to reshare. Caption is the commentary. Cannot be combined with media, article, or poll.',
    nullable: true,
    required: false,
  })
  reshare_post_id?: string;
}

export class AccountConfigurationDto {
  @ApiProperty({
    description:
      'ID of the social account, you want to apply the configuration to',
    type: String,
    required: true,
  })
  social_account_id: string;

  @ApiProperty({
    description: 'Configuration for the social account',
    required: true,
    type: AccountConfigurationDetailsDto,
  })
  configuration: PlatformConfiguration;
}
