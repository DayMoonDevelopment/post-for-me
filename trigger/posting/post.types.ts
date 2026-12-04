export interface PostResult {
  provider_connection_id: string;
  success: boolean;
  error_message?: string;
  post_id: string;
  provider_post_url?: string;
  provider_post_id?: string;
  details?: any;
}

export interface UserTag {
  id: string;
  type: string;
  platform: string;
  x?: number;
  y?: number;
}

export interface TwitterPoll {
  duration_minutes: number;
  options: string[];
  reply_settings?: string;
}

export type Provider =
  | "facebook"
  | "instagram"
  | "x"
  | "tiktok"
  | "youtube"
  | "pinterest"
  | "linkedin"
  | "bluesky"
  | "threads";

export interface Post {
  caption: string;
  api_key: string;
  id: string;
  post_at: string;
  project_id: string;
  social_post_provider_connections: {
    social_provider_connections: {
      provider: Provider;
      id: string;
      social_provider_user_name: string | null | undefined;
      access_token: string;
      refresh_token: string | null;
      access_token_expires_at: Date | null;
      refresh_token_expires_at: Date | null;
      social_provider_user_id: string;
      social_provider_metadata: any;
    };
  }[];
  social_post_media: {
    id: string;
    url: string;
    thumbnail_url: string | null;
    thumbnail_timestamp_ms: number | null;
    provider: Provider | null;
    provider_connection_id: string | null;
    alt_text: string | null;
    tags: UserTag[] | null;
    skip_processing: boolean | null;
    index: number;
  }[];
  social_post_configurations: {
    caption: string | null;
    provider: Provider | null;
    provider_connection_id: string | null;
    provider_data: PlatformConfiguration;
  }[];
}

export interface PostValidation {
  isValid: boolean;
  errors: string[];
}

export interface SocialAccount {
  provider: Provider;
  id: string;
  social_provider_user_name: string | null | undefined;
  access_token: string;
  refresh_token: string | null;
  access_token_expires_at: Date | null;
  refresh_token_expires_at: Date | null;
  social_provider_user_id: string;
  social_provider_metadata: any;
}

export interface RefreshTokenResult {
  access_token: string | undefined;
  expires_at: string;
  refresh_token?: string | null;
}

export interface PostMedia {
  postId?: string;
  mediaProcessingBackend?: import("../media/media-processing-backend").MediaProcessingBackend;
  stored?: import("../media/media-recipes").StoredMedia;
  thumbnail_stored?: import("../media/media-recipes").StoredMedia;
  id: string;
  url: string;
  thumbnail_url?: string | null;
  thumbnail_timestamp_ms?: number | null;
  type: string;
  alt_text?: string | null;
  tags?: UserTag[] | null;
  skip_processing?: boolean | null;
}

export interface AccountConfiguration {
  account_id: number;
  caption?: string;
  media?: PostMedia[];
}

export interface AccountConfigurationParent {
  account_configurations?: AccountConfiguration[];
}

export interface PinterestConfiguration {
  caption?: string;
  title?: string;
  board_ids?: string[];
  link?: string;
  media?: PostMedia[];
}

export interface InstagramAudioConfiguration {
  audio_id: string;
  audio_volume?: number;
  video_volume?: number;
}

export interface InstagramConfiguration {
  caption?: string;
  placement?: string;
  media?: PostMedia[];
  collaborators?: string[];
  share_to_feed?: boolean;
  location?: string;
  trial_reel_type?: string;
  audio_name?: string;
  audio_configuration?: InstagramAudioConfiguration;
  is_ai_generated?: boolean;
}

export interface TiktokConfiguration {
  caption?: string;
  title?: string;
  media?: PostMedia[];
  privacy_status?: string;
  allow_comment?: boolean;
  allow_duet?: boolean;
  allow_stitch?: boolean;
  disclose_your_brand?: boolean;
  disclose_branded_content?: boolean;
  is_ai_generated?: boolean;
  is_draft?: boolean;
  auto_add_music?: boolean;
}

export interface TikTokBusinessMusicSoundInfo {
  /** Video: discovered song_clip_id. Photos: commercial music library track ID. */
  music_sound_id: string;
  /** Defaults to 50 for videos; not sent for photos. */
  music_sound_volume?: number;
  /** Clip offsets in milliseconds. */
  music_sound_start?: number;
  music_sound_end?: number;
  video_original_sound_volume?: number;
}

export interface TiktokBusinessConfiguration extends TiktokConfiguration {
  music_sound_info?: TikTokBusinessMusicSoundInfo;
}

export interface TwitterConfiguration {
  made_with_ai?: boolean;
  paid_partnership?: boolean;
  caption?: string;
  media?: PostMedia[];
  poll?: TwitterPoll;
  community_id?: string;
  quote_tweet_id?: string;
  reply_to_tweet_id?: string;
  reply_settings?: string;
}

export interface YoutubeLocalization {
  title?: string;
  description?: string;
}

export interface YoutubeConfiguration {
  caption?: string;
  // snippet fields
  title?: string;
  description?: string;
  tags?: string[];
  category_id?: string;
  default_language?: string;
  localizations?: Record<string, YoutubeLocalization>;
  // status fields
  privacy_status?: string;
  embeddable?: boolean;
  license?: string;
  public_stats_viewable?: boolean;
  publish_at?: string;
  made_for_kids?: boolean;
  contains_synthetic_media?: boolean;
  // paidProductPlacementDetails fields
  has_paid_product_placement?: boolean;
  // recordingDetails fields
  recording_date?: string;
  media?: PostMedia[];
}

export interface FacebookConfiguration {
  /** AI disclosure for Reels and video Stories only. */
  is_ai_generated?: boolean;
  caption?: string;
  placement?: string;
  media?: PostMedia[];
  location?: string;
  collaborators?: string[];
  set_caption_for_each_image?: boolean;
}

export interface LinkedinConfiguration {
  caption?: string;
  title?: string;
  media?: PostMedia[];
  reshare_post_id?: string;
}

export interface BlueskyConfiguration {
  caption?: string;
  media?: PostMedia[];
  langs?: string[];
  self_labels?: ("porn" | "sexual" | "nudity" | "graphic-media")[];
  tags?: string[];
  reply?: { root: BlueskyStrongRef; parent: BlueskyStrongRef };
  quote?: BlueskyStrongRef;
  external?: {
    uri: string;
    title: string;
    description: string;
    thumb_url?: string;
  };
  video_captions?: { lang: string; url: string }[];
  reply_controls?: {
    allow: (
      | { type: "mention" | "follower" | "following" }
      | { type: "list"; list: string }
    )[];
  };
  allow_quotes?: boolean;
}

export interface BlueskyStrongRef {
  uri: string;
  cid: string;
}

export interface ThreadsConfiguration {
  caption?: string;
  location?: "reels" | "timeline";
  media?: PostMedia[];
}

export interface TempMedia {
  key: string;
  bucket: string;
}

export type PlatformConfiguration =
  | PinterestConfiguration
  | InstagramConfiguration
  | TiktokConfiguration
  | TiktokBusinessConfiguration
  | TwitterConfiguration
  | YoutubeConfiguration
  | FacebookConfiguration
  | LinkedinConfiguration
  | BlueskyConfiguration
  | ThreadsConfiguration;

export interface PlatformAppCredentials {
  app_id: string;
  app_secret: string;
}

export interface IndividualPostData {
  stripeCustomerId: string;
  teamId: string;
  platform: string;
  postId: string;
  media: PostMedia[];
  caption: string;
  account: SocialAccount;
  projectId: string;
  isSystemProject: boolean;
  platformConfig: PlatformConfiguration;
  appCredentials: PlatformAppCredentials;
}
