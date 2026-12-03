import { PostClient } from "../post-client";
import axios from "axios";
import {
  FacebookConfiguration,
  PlatformAppCredentials,
  PostMedia,
  PostResult,
  RefreshTokenResult,
  SocialAccount,
} from "../post.types";
import { logger, tasks, wait } from "@trigger.dev/sdk";
import type { copyMediaToSupabase } from "../../media/copy-media-to-supabase";
import type { uploadFacebookThumbnail } from "../uploads/upload-facebook-thumbnail";
import { normalizePlatform } from "../../lib/platform.utils";
import {
  extractPlatformError,
  PlatformApiError,
  wrapResponseDataError,
} from "../platform-error";

interface FacebookPhotoPayload {
  url: string;
  published: boolean;
  caption?: string;
  access_token: string;
  tags?: any[];
  place?: string;
  alt_text_custom?: string;
}

export class FacebookPostClient extends PostClient {
  #appCredentials: PlatformAppCredentials;
  #completeStatuses = [
    "error",
    "expired",
    "ready",
    "upload_failed",
    "upload_complete",
  ];

  #graphApiUrl = (
    process.env.FACEBOOK_GRAPH_API_URL || "https://graph.facebook.com"
  ).replace(/\/+$/, "");
  #graphVideoApiUrl = (
    process.env.FACEBOOK_GRAPH_VIDEO_API_URL ||
    "https://graph-video.facebook.com"
  ).replace(/\/+$/, "");
  #apiVersion = process.env.FACEBOOK_API_VERSION || "v25.0";
  #oauthApiVersion = process.env.FACEBOOK_OAUTH_API_VERSION || "v20.0";

  get #baseUrl(): string {
    return `${this.#graphApiUrl}/${this.#apiVersion}`;
  }

  get #videoBaseUrl(): string {
    return `${this.#graphVideoApiUrl}/${this.#apiVersion}`;
  }

  static readonly READ_BACK_MAX_ATTEMPTS = 4; // 1 initial try + 3 retries
  static readonly READ_BACK_INITIAL_DELAY_MS = 1_000;
  // With 3 retries and doubling from the initial delay, the backoff only ever
  // reaches 1s, 2s, 4s before the loop exhausts its attempts — this cap is
  // set to that real ceiling rather than a higher value that's never used.
  static readonly READ_BACK_MAX_DELAY_MS = 4_000;
  static readonly RETRYABLE_RATE_LIMIT_CODES = new Set([4, 17, 32, 613]); // Meta Graph API rate-limit error codes
  static readonly PHOTO_UPLOAD_RETRY_DELAYS_SECONDS = [5, 15];

  constructor(appCredentials: PlatformAppCredentials) {
    super(appCredentials);
    this.#appCredentials = appCredentials;
  }

  async refreshAccessToken(
    account: SocialAccount,
  ): Promise<RefreshTokenResult> {
    try {
      const refreshParams = {
        grant_type: "fb_exchange_token",
        client_id: this.#appCredentials.app_id,
        client_secret: this.#appCredentials.app_secret,
        fb_exchange_token: account.access_token,
      };
      this.requests.push({
        refreshRequest: `${this.#graphApiUrl}/${this.#oauthApiVersion}/oauth/access_token`,
      });
      const response = await axios.get(
        `${this.#graphApiUrl}/${this.#oauthApiVersion}/oauth/access_token`,
        {
          params: refreshParams,
        },
      );

      if (!response.data.access_token) {
        console.error("Failed to refresh Facebook token", response.data);
        throw new Error("No access token in refresh response");
      }

      return {
        access_token: response.data.access_token,
        expires_at: new Date(
          Date.now() + 60 * 24 * 60 * 60 * 1000,
        ).toISOString(),
      };
    } catch (error) {
      console.error(
        "Error refreshing Facebook token:",
        error.response?.data || error.message,
      );
      throw error;
    }
  }

  async post({
    postId,
    account,
    caption,
    media,
    platformConfig,
  }: {
    postId: string;
    account: SocialAccount;
    caption: string;
    media: PostMedia[];
    platformConfig: FacebookConfiguration;
  }): Promise<PostResult> {
    try {
      let platformId;
      let platformUrl: string | undefined | null = undefined;
      let feedPostId: string | undefined;

      switch (true) {
        case media.length === 0: {
          platformId = await this.#createTextPost({ account, caption });
          break;
        }
        case media.length === 1: {
          // For single media posts (image or video)
          let medium = media[0];

          if (medium.type === "video") {
            if (["stories", "reels"].includes(platformConfig?.placement ?? "")) {
              // Meta's Reel/story URL fetchers may retain the old R2 robots policy.
              try {
                const copied = await tasks.triggerAndWait<typeof copyMediaToSupabase>(
                  "copy-media-to-supabase",
                  { url: medium.url },
                );
                if (!copied.ok) {
                  throw new Error("Failed to copy Facebook media to Supabase");
                }
                medium = { ...medium, url: copied.output };
              } catch {
                logger.warn("Facebook media copy failed; falling back to R2", {
                  postId,
                  mediumId: medium.id,
                  placement: platformConfig.placement,
                });
              }
            }
            switch (platformConfig?.placement) {
              case "stories": {
                platformId = await this.#publishVideoStory({
                  account,
                  medium,
                  platformConfig,
                });

                platformUrl = await this.#getStoryUrl({
                  platformId,
                  accessToken: account.access_token,
                });
                break;
              }
              case "reels": {
                const reelResult = await this.#publishReel({
                  account,
                  caption,
                  medium,
                  platformConfig,
                });

                platformId = reelResult.id;
                feedPostId = reelResult.feedPostId;

                platformUrl = `https://www.facebook.com/reel/${platformId}/`;
                break;
              }
              default: {
                const videoResult = await this.#publishVideo({
                  account,
                  caption,
                  medium,
                });

                platformId = videoResult.id;
                feedPostId = videoResult.feedPostId;

                if (medium.thumbnail_url) {
                  await this.#uploadThumbnail({
                    thumbnailUrl: medium.thumbnail_url,
                    videoId: platformId,
                    accessToken: account.access_token,
                  });
                }

                platformUrl = `https://facebook.com/${account.social_provider_user_id}/videos/${platformId}`;

                break;
              }
            }
            break;
          }

          switch (platformConfig?.placement) {
            case "stories": {
              platformId = await this.#publishPhotoStory({
                account,
                caption,
                medium,
                platformConfig,
              });

              platformUrl = await this.#getStoryUrl({
                platformId,
                accessToken: account.access_token,
              });
              break;
            }
            default: {
              platformId = await this.#publishPhoto({
                account,
                caption,
                medium,
                platformConfig,
              });
              break;
            }
          }

          break;
        }
        case media.length > 1: {
          platformId = await this.#createCarouselPost({
            account,
            caption,
            media,
            platformConfig,
          });
          break;
        }
      }

      if (!platformUrl) {
        this.requests.push({
          postRequest: {
            url: `${this.#baseUrl}/${platformId}`,
            params: {
              fields: "permalink_url",
            },
          },
        });
        // Get the permalink URL for non-video posts
        const postResponse = await axios.get(
          `${this.#baseUrl}/${platformId}`,
          {
            params: {
              fields: "permalink_url",
              access_token: account.access_token,
            },
          },
        );

        this.responses.push({ postResponse: postResponse.data });
        platformUrl = postResponse.data.permalink_url;
      }

      return {
        success: true,
        post_id: postId,
        provider_connection_id: account.id,
        provider_post_id: feedPostId ?? platformId,
        provider_post_url: platformUrl ?? "https://www.facebook.com/profile",
        details: {
          requests: this.requests,
          responses: this.responses,
          raw_media_id: platformId,
        },
      };
    } catch (error) {
      console.error(
        "Error posting to Facebook:",
        error.response?.data || error.message,
      );

      const platformError = extractPlatformError(error);

      if (this.isTerminalAuthError(error)) {
        return {
          success: false,
          post_id: postId,
          provider_connection_id: account.id,
          error_message: this.buildAuthErrorMessage(error),
          details: {
            error: platformError.data ?? { message: platformError.message },
            requests: this.requests,
            responses: this.responses,
          },
        };
      }

      return {
        success: false,
        post_id: postId,
        provider_connection_id: account.id,
        details: {
          error: platformError.data ?? { message: platformError.message },
          requests: this.requests,
          responses: this.responses,
        },
        error_message: `Failed to post to Facebook ${platformError.message}`,
      };
    }
  }

  async #createTextPost({
    account,
    caption,
  }: {
    account: SocialAccount;
    caption: string;
  }): Promise<string> {
    const urlRegex = /(https?:\/\/[^\s]+)/g;
    const matches = Array.from(caption.matchAll(urlRegex));

    const postData: {
      message: string;
      access_token: string;
      published: boolean;
      link?: string;
      place?: string;
    } = {
      message: caption,
      access_token: account.access_token,
      published: true,
    };

    // If URL found, add it as a link parameter
    if (matches.length > 0) {
      // Clean up the URL (remove trailing punctuation)
      const link = matches[0][0].replace(/[.,;!?)]+$/, "");
      postData.link = link;
    }

    this.requests.push({
      createTextRequest: {
        url: `${this.#baseUrl}/${account.social_provider_user_id}/feed`,
      },
    });

    const response = await axios.post(
      `${this.#baseUrl}/${account.social_provider_user_id}/feed`,
      postData,
    );

    this.responses.push({ createTextResponse: response.data });

    if (response.data.error) {
      throw wrapResponseDataError(response.data, "Failed to post");
    }
    return response.data.id;
  }

  async #uploadPhoto({
    account,
    medium,
    payload,
    placement,
  }: {
    account: SocialAccount;
    medium: PostMedia;
    payload: FacebookPhotoPayload;
    placement: "feed" | "carousel" | "stories";
  }): Promise<{ id: string; post_id?: string }> {
    const url = `${this.#baseUrl}/${account.social_provider_user_id}/photos`;
    let mediaHostname: string | undefined;
    try {
      mediaHostname = new URL(payload.url).hostname;
    } catch {
      // Invalid URLs are left to Graph validation; never log the raw URL.
    }
    const metadata = {
      url,
      placement,
      mediaId: medium.id,
      mediaHostname,
      captionLength: payload.caption?.length ?? 0,
      tagCount: payload.tags?.length ?? 0,
      hasLocation: Boolean(payload.place),
    };
    const maxAttempts = FacebookPostClient.PHOTO_UPLOAD_RETRY_DELAYS_SECONDS.length + 1;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      this.requests.push({ photoRequest: { ...metadata, attempt } });
      const startedAt = Date.now();
      let responseHeaders: Record<string, any> | undefined;
      try {
        const response = await axios.post(url, payload);
        responseHeaders = response.headers;
        if (response.data?.error) {
          throw new PlatformApiError("Failed to upload photo", {
            message: response.data.error.message || "Failed to upload photo",
            status: response.status,
            data: response.data,
          });
        }
        const outcome = {
          ...metadata,
          attempt,
          durationMs: Date.now() - startedAt,
          status: response.status,
          outcome: "success",
        };
        this.responses.push({ photoResponse: response.data, photoUpload: outcome });
        logger.info("Facebook photo upload succeeded", outcome);
        return response.data;
      } catch (error) {
        const details = extractPlatformError(error);
        const graphError = (details.data as any)?.error;
        const code = graphError?.code;
        const permanent = this.isTerminalAuthError(error) ||
          code === 10 || code === 100 || code === 324 ||
          (code >= 200 && code <= 299);
        // Unknown/service errors (including code 1/subcode 99), transient
        // flags, timeouts and 5xx responses can follow a successful write.
        // Only retry explicit rate-limit rejections, never ambiguous outcomes.
        const ambiguous = code === 1 || code === 2 ||
          (details.status !== undefined && details.status >= 500);
        const retryable = !permanent && !ambiguous && (
          FacebookPostClient.RETRYABLE_RATE_LIMIT_CODES.has(code) ||
          details.status === 429
        );
        const willRetry = retryable && attempt < maxAttempts;
        const headers = responseHeaders ?? (error as any)?.response?.headers;
        const diagnostics = {
          ...metadata,
          attempt,
          durationMs: Date.now() - startedAt,
          outcome: "error",
          status: details.status,
          code,
          subcode: graphError?.error_subcode,
          isTransient: graphError?.is_transient,
          fbtraceId: graphError?.fbtrace_id,
          traceId: headers?.["x-fb-trace-id"],
          requestId: headers?.["x-fb-request-id"],
          appUsage: headers?.["x-app-usage"],
          pageUsage: headers?.["x-page-usage"],
          businessUsage: headers?.["x-business-use-case-usage"],
          willRetry,
          retryDelaySeconds: willRetry
            ? FacebookPostClient.PHOTO_UPLOAD_RETRY_DELAYS_SECONDS[attempt - 1]
            : undefined,
        };
        this.responses.push({ photoUpload: diagnostics });
        logger.warn("Facebook photo upload failed", diagnostics);
        if (!willRetry) throw error;
        await wait.for({ seconds: diagnostics.retryDelaySeconds! });
      }
    }
    throw new Error("Facebook photo upload attempts exhausted");
  }

  async #publishPhoto({
    account,
    caption,
    medium,
    platformConfig,
  }: {
    account: SocialAccount;
    caption: string;
    medium: PostMedia;
    platformConfig: FacebookConfiguration;
  }): Promise<string> {
    const fileUrl = await this.getSignedUrlForFile(medium);
    const payload: FacebookPhotoPayload = {
      url: fileUrl,
      published: false,
      caption,
      access_token: account.access_token,
    };

    if (medium.tags && medium.tags.length > 0) {
      payload.tags = medium.tags
        .filter(
          (t) => normalizePlatform(t.platform) === "facebook" && t.type == "user",
        )
        .map((t) => ({
          x: t.x,
          y: t.y,
          tag_uid: t.id,
        }));
    }

    if (medium.alt_text) {
      payload.alt_text_custom = medium.alt_text;
    }

    const photoResponse = await this.#uploadPhoto({
      account, medium, payload, placement: "feed",
    });

    // Upload and feed publication are distinct operations. An album photo
    // (or an upload response's post_id) is not proof of a published feed post.
    if (!photoResponse.id) {
      throw new Error("Facebook photo upload response missing id");
    }

    const url = `${this.#baseUrl}/${account.social_provider_user_id}/feed`;
    const body = {
      message: caption,
      attached_media: [{ media_fbid: photoResponse.id }],
      published: true,
      access_token: account.access_token,
      ...(platformConfig?.location ? { place: platformConfig.location } : {}),
    };
    const metadata = {
      url,
      photoId: photoResponse.id,
      mediaId: medium.id,
      captionLength: caption.length,
      hasLocation: Boolean(platformConfig?.location),
    };
    this.requests.push({ publishPhotoPostRequest: metadata });
    const startedAt = Date.now();
    let responseHeaders: Record<string, any> | undefined;
    try {
      // Deliberately no write retries: a failed response may still create a post.
      const response = await axios.post(url, body);
      responseHeaders = response.headers;
      this.responses.push({ publishPhotoPostResponse: response.data });
      if (response.data?.error) {
        throw wrapResponseDataError(response.data, "Failed to publish photo post", response.status);
      }
      if (!response.data?.id) {
        throw new Error("Facebook photo feed publish response missing id");
      }
      return response.data.id;
    } catch (error) {
      const details = extractPlatformError(error);
      const graphError = (details.data as any)?.error;
      const headers = responseHeaders ?? (error as any)?.response?.headers;
      const diagnostics = {
        ...metadata,
        durationMs: Date.now() - startedAt,
        status: details.status,
        code: graphError?.code,
        subcode: graphError?.error_subcode,
        fbtraceId: graphError?.fbtrace_id,
        traceId: headers?.["x-fb-trace-id"],
        requestId: headers?.["x-fb-request-id"],
        outcome: "error",
        willRetry: false,
      };
      this.responses.push({ publishPhotoPost: diagnostics });
      logger.warn("Facebook photo uploaded but feed publication was not confirmed", diagnostics);
      throw error;
    }
  }

  async #createCarouselPost({
    account,
    caption,
    media,
    platformConfig,
  }: {
    account: SocialAccount;
    caption: string;
    media: PostMedia[];
    platformConfig: FacebookConfiguration;
  }): Promise<string> {
    const mediaIds = [];
    const setCaptionForEachImage =
      platformConfig?.set_caption_for_each_image ?? true;

    // Upload each image
    for (const medium of media) {
      if (medium.type == "video") {
        continue;
      }
      const fileUrl = await this.getSignedUrlForFile(medium);
      const payload: FacebookPhotoPayload = {
        url: fileUrl,
        published: false,
        access_token: account.access_token,
      };

      if (setCaptionForEachImage) {
        payload.caption = caption;
      }

      if (medium.alt_text) {
        payload.alt_text_custom = medium.alt_text;
      }

      if (medium.tags && medium.tags.length > 0) {
        payload.tags = medium.tags
          .filter(
            (t) => normalizePlatform(t.platform) === "facebook" && t.type == "user",
          )
          .map((t) => ({
            x: t.x,
            y: t.y,
            tag_uid: t.id,
          }));
      }

      const photoResponse = await this.#uploadPhoto({
        account, medium, payload, placement: "carousel",
      });
      mediaIds.push({ media_fbid: photoResponse.id });
    }

    this.requests.push({
      createCarouselPostRequest: {
        url: `${this.#baseUrl}/${account.social_provider_user_id}/feed`,
        body: {
          message: caption,
          attached_media: mediaIds,
        },
      },
    });

    const carouselBody: {
      message: string;
      access_token: string;
      attached_media: {
        media_fbid: any;
      }[];
      place?: string;
    } = {
      message: caption,
      access_token: account.access_token,
      attached_media: mediaIds,
    };

    if (platformConfig?.location) {
      carouselBody.place = platformConfig.location;
    }
    // Create the carousel post
    const response = await axios.post(
      `${this.#baseUrl}/${account.social_provider_user_id}/feed`,
      carouselBody,
    );

    this.responses.push({ createCarouselPostResponse: response.data });

    if (response.data.error) {
      throw wrapResponseDataError(response.data, "Failed to create carousel");
    }

    return response.data.id;
  }


  async #resolveFeedPostId({
    mediaId,
    accessToken,
    attempts = 3,
    delayMs = 2000,
  }: {
    mediaId: string;
    accessToken: string;
    attempts?: number;
    delayMs?: number;
  }): Promise<string | undefined> {
    for (let attempt = 0; attempt < attempts; attempt++) {
      this.requests.push({
        resolveFeedPostIdRequest: {
          url: `${this.#graphApiUrl}/${mediaId}`,
          params: { fields: "post_id" },
        },
      });

      try {
        const response = await axios.get(
          `${this.#graphApiUrl}/${mediaId}`,
          {
            params: { fields: "post_id", access_token: accessToken },
          },
        );

        this.responses.push({ resolveFeedPostIdResponse: response.data });

        if (response.data?.post_id) {
          return response.data.post_id;
        }
      } catch (err) {
        logger.error("Error resolving Facebook feed post id", {
          err,
          mediaId,
        });
      }

      if (attempt < attempts - 1) {
        await wait.for({ seconds: delayMs / 1000 });
      }
    }

    logger.error(
      "Unable to resolve Facebook feed post id; provider_post_id will fall back to the raw media id",
      { mediaId },
    );
    return undefined;
}

  #isRetryableReadBackError(error: any): boolean {
    if (this.isTerminalAuthError(error)) return false;

    const graphError = error?.response?.data?.error;
    const status = error?.response?.status;
    const message: string = (
      graphError?.message ||
      error?.message ||
      ""
    ).toLowerCase();

    // Facebook returns this exact code/message shape both for a video that
    // isn't replicated yet (transient) and for a genuinely invalid/deleted
    // object id (permanent) — Graph API gives no field to tell them apart.
    // Treating it as retryable is a deliberate trade-off: a permanent case
    // pays for READ_BACK_MAX_ATTEMPTS - 1 wasted retries (a few seconds)
    // before failing, which is cheap next to silently failing a real
    // eventual-consistency race on the first read-back (PFM-1057).
    const isNotYetVisible =
      graphError?.code === 100 && message.includes("does not exist");
    const isRateLimited =
      (graphError?.code !== undefined &&
        FacebookPostClient.RETRYABLE_RATE_LIMIT_CODES.has(graphError.code)) ||
      status === 429;
    const isServerOrNetworkError = !error?.response || status >= 500;

    return isNotYetVisible || isRateLimited || isServerOrNetworkError;
  }

  async #getObjectStatusWithRetry({
    url,
    accessToken,
    objectId,
    label,
  }: {
    url: string;
    accessToken: string;
    objectId: string;
    label: string;
  }) {
    let attempt = 0;
    let delay = FacebookPostClient.READ_BACK_INITIAL_DELAY_MS;
    let lastErr: any;

    while (attempt < FacebookPostClient.READ_BACK_MAX_ATTEMPTS) {
      attempt++;
      try {
        return await axios.get(url, {
          headers: {
            Authorization: `OAuth ${accessToken}`,
            "Content-Type": "application/json; charset=UTF-8",
          },
        });
      } catch (err) {
        lastErr = err;
        if (
          attempt >= FacebookPostClient.READ_BACK_MAX_ATTEMPTS ||
          !this.#isRetryableReadBackError(err)
        ) {
          throw err;
        }

        logger.warn(`Retrying Facebook ${label} status read-back`, {
          objectId,
          attempt,
          maxAttempts: FacebookPostClient.READ_BACK_MAX_ATTEMPTS,
          delayMs: delay,
          error: (err as any)?.response?.data || (err as any)?.message,
        });

        await wait.for({ seconds: delay / 1000 });
        delay = Math.min(delay * 2, FacebookPostClient.READ_BACK_MAX_DELAY_MS);
      }
    }

    throw lastErr;
  }

  async #publishVideo({
    account,
    caption,
    medium,
  }: {
    account: SocialAccount;
    caption: string;
    medium: PostMedia;
  }): Promise<{ id: string; feedPostId?: string }> {
    const fileUrl = await this.getSignedUrlForFile(medium);
    this.requests.push({
      videoRequest: {
        url: `${this.#videoBaseUrl}/${account.social_provider_user_id}/videos`,
        data: {
          file_url: fileUrl,
          description: caption,
        },
      },
    });
    const videoResponse = await axios.post(
      `${this.#videoBaseUrl}/${account.social_provider_user_id}/videos`,
      {
        file_url: fileUrl,
        description: caption,
        access_token: account.access_token,
      },
    );

    const videoResponseData = videoResponse.data;

    this.responses.push({ videoResponse: videoResponseData });

    if (videoResponseData?.error) {
      console.error(videoResponseData);
      throw wrapResponseDataError(videoResponseData, "Failed to publish video");
    }

    let status = "processing";
    let statusResponse;
    let attempts = 0;
    const delay = 5000;
    const maxAttempts = 48;

    while (status === "processing" && attempts < maxAttempts) {
      this.requests.push({
        statusRequest: {
          url: `${this.#graphApiUrl}/${videoResponseData.id}?fields=status`,
        },
      });
      statusResponse = await this.#getObjectStatusWithRetry({
        url: `${this.#graphApiUrl}/${videoResponseData.id}?fields=status`,
        accessToken: account.access_token,
        objectId: videoResponseData.id,
        label: "video",
      });

      this.responses.push({ statusResponse: statusResponse.data });

      status = statusResponse.data?.status?.video_status;
      attempts++;

      await wait.for({ seconds: delay / 1000 });
    }

    if (status === "error") {
      throw new PlatformApiError("Failed to process video", {
        message: "Failed to process video",
        data: statusResponse?.data,
      });
    }

    const feedPostId = await this.#resolveFeedPostId({
      mediaId: videoResponseData.id,
      accessToken: account.access_token,
    });

    return { id: videoResponseData.id, feedPostId };
  }

  async #publishVideoStory({
    account,
    medium,
    platformConfig,
  }: {
    account: SocialAccount;
    medium: PostMedia;
    platformConfig: FacebookConfiguration;
  }): Promise<string> {
    const uploadSessionResponse = await axios.post(
      `${this.#baseUrl}/${account.social_provider_user_id}/video_stories`,
      {
        upload_phase: "start",
        access_token: account.access_token,
      },
    );

    const uploadSessionResponseData = uploadSessionResponse.data;

    if (uploadSessionResponseData?.error) {
      console.error(uploadSessionResponseData);
      throw wrapResponseDataError(
        uploadSessionResponseData,
        "Failed to create upload session",
      );
    }

    const fileUrl = await this.getSignedUrlForFile(medium);

    logger.info("Upload Started", { uploadSessionResponseData });
    const uploadVideoResponse = await axios.post(
      uploadSessionResponseData.upload_url,
      {},
      {
        headers: {
          Authorization: `OAuth ${account.access_token}`,
          file_url: fileUrl,
        },
      },
    );

    const uploadVideoResponseData = uploadVideoResponse.data;

    if (uploadVideoResponseData?.error) {
      console.error(uploadVideoResponseData);
      throw wrapResponseDataError(
        uploadVideoResponseData,
        "Failed to upload video",
      );
    }

    let videoStatus = "processing";
    let videoStatusResponse;
    let vidoeAttempts = 0;
    const videoDelay = 5000;
    const videoMaxAttempts = 48;

    while (
      !this.#completeStatuses.includes(videoStatus) &&
      vidoeAttempts < videoMaxAttempts
    ) {
      videoStatusResponse = await this.#getObjectStatusWithRetry({
        url: `${this.#graphApiUrl}/${uploadSessionResponseData.video_id}?fields=status`,
        accessToken: account.access_token,
        objectId: uploadSessionResponseData.video_id,
        label: "video_story",
      });

      videoStatus = videoStatusResponse.data?.status?.video_status;
      vidoeAttempts++;

      logger.info("Video processing wating", {
        data: videoStatusResponse.data,
        videoStatus,
        videoDelay,
        vidoeAttempts,
      });
      await wait.for({ seconds: videoDelay / 1000 });
    }

    if (videoStatus === "error") {
      throw new PlatformApiError("Failed to process video", {
        message: "Failed to process video",
        data: videoStatusResponse?.data,
      });
    }

    const createdMediaId = uploadSessionResponseData.video_id;

    const storyResponse = await axios.post(
      `${this.#baseUrl}/${account.social_provider_user_id}/video_stories`,
      {
        video_id: createdMediaId,
        upload_phase: "finish",
        access_token: account.access_token,
        ...(platformConfig?.is_ai_generated != null
          ? { is_ai_generated: platformConfig.is_ai_generated }
          : {}),
      },
    );

    const storyResponseData = storyResponse.data;

    logger.info("Story response", { storyResponseData });

    if (storyResponseData?.error) {
      throw wrapResponseDataError(storyResponseData, "Failed to create story");
    }

    let status = "processing";
    let statusResponse;
    let attempts = 0;
    const delay = 5000;
    const maxAttempts = 48;

    while (
      !["error", "completed", "complete"].includes(status) &&
      attempts < maxAttempts
    ) {
      statusResponse = await this.#getObjectStatusWithRetry({
        url: `${this.#graphApiUrl}/${createdMediaId}?fields=status`,
        accessToken: account.access_token,
        objectId: createdMediaId,
        label: "video_story_finish",
      });

      status = statusResponse.data?.status?.processing_phase?.status;
      attempts++;

      logger.info("Video processing wating", {
        data: statusResponse.data,
        status,
        delay,
        attempts,
      });

      await wait.for({ seconds: delay / 1000 });
    }

    if (status === "error") {
      const errorMessage = statusResponse?.data?.status?.processing_phase?.errors
        ?.map((error: { message?: string }) => error.message)
        .join(", ");
      throw new PlatformApiError(`Failed to process video ${errorMessage}`, {
        message: errorMessage || "Failed to process video",
        data: statusResponse?.data,
      });
    }

    return storyResponseData?.post_id;
  }

  async #publishPhotoStory({
    account,
    caption,
    medium,
    platformConfig,
  }: {
    account: SocialAccount;
    caption: string;
    medium: PostMedia;
    platformConfig: FacebookConfiguration;
  }): Promise<string> {
    const fileUrl = await this.getSignedUrlForFile(medium);
    const payload: FacebookPhotoPayload = {
      url: fileUrl,
      caption,
      published: false,
      access_token: account.access_token,
    };

    if (medium.tags && medium.tags.length > 0) {
      payload.tags = medium.tags
        .filter(
          (t) => normalizePlatform(t.platform) === "facebook" && t.type == "user",
        )
        .map((t) => ({
          x: t.x,
          y: t.y,
          tag_uid: t.id,
        }));
    }

    if (platformConfig?.location) {
      payload.place = platformConfig.location;
    }

    const photoResponse = await this.#uploadPhoto({
      account, medium, payload, placement: "stories",
    });

    const createdMediaId = photoResponse.id;

    const storyResponse = await axios.post(
      `${this.#baseUrl}/${account.social_provider_user_id}/photo_stories`,
      {
        photo_id: createdMediaId,
        access_token: account.access_token,
      },
    );

    const storyResponseData = storyResponse.data;

    logger.info("Story response", { storyResponseData });

    if (storyResponseData?.error) {
      throw wrapResponseDataError(storyResponseData, "Failed to create story");
    }

    return storyResponseData?.post_id;
  }

  async #getStoryUrl({
    platformId,
    accessToken,
  }: {
    platformId: string;
    accessToken: string;
  }): Promise<string | undefined> {
    const postResponse = await axios.get(
      `${this.#baseUrl}/${platformId}?fields=url&access_token=${accessToken}`,
    );

    const postResponseData = postResponse.data as {
      url: string;
    };

    return postResponseData?.url;
  }

  async #publishReel({
    account,
    caption,
    medium,
    platformConfig,
  }: {
    account: SocialAccount;
    medium: PostMedia;
    caption: string;
    platformConfig: FacebookConfiguration;
  }): Promise<{ id: string; feedPostId?: string }> {
    const uploadSessionResponse = await axios.post(
      `${this.#baseUrl}/${account.social_provider_user_id}/video_reels`,
      {
        upload_phase: "start",
        access_token: account.access_token,
      },
    );

    const uploadSessionResponseData = uploadSessionResponse.data;

    if (uploadSessionResponseData?.error) {
      console.error(uploadSessionResponseData);
      throw wrapResponseDataError(
        uploadSessionResponseData,
        "Failed to create upload session",
      );
    }

    const fileUrl = await this.getSignedUrlForFile(medium);

    logger.info("Upload Started", { uploadSessionResponseData });
    const uploadVideoResponse = await axios.post(
      uploadSessionResponseData.upload_url,
      null,
      {
        headers: {
          Authorization: `OAuth ${account.access_token}`,
          file_url: fileUrl,
        },
      },
    );

    const uploadVideoResponseData = uploadVideoResponse.data;

    if (uploadVideoResponseData?.error) {
      console.error(uploadVideoResponseData);
      throw wrapResponseDataError(
        uploadVideoResponseData,
        "Failed to upload video",
      );
    }

    let videoStatus = "processing";
    let videoStatusResponse;
    let vidoeAttempts = 0;
    const videoDelay = 5000;
    const videoMaxAttempts = 48;

    while (
      !this.#completeStatuses.includes(videoStatus) &&
      vidoeAttempts < videoMaxAttempts
    ) {
      videoStatusResponse = await this.#getObjectStatusWithRetry({
        url: `${this.#graphApiUrl}/${uploadSessionResponseData.video_id}?fields=status`,
        accessToken: account.access_token,
        objectId: uploadSessionResponseData.video_id,
        label: "reel",
      });

      videoStatus = videoStatusResponse.data?.status?.video_status;
      vidoeAttempts++;

      logger.info("Video processing wating", {
        data: videoStatusResponse.data,
        videoStatus,
        videoDelay,
        vidoeAttempts,
      });
      await wait.for({ seconds: videoDelay / 1000 });
    }

    if (videoStatus === "error") {
      throw new PlatformApiError("Failed to process video", {
        message: "Failed to process video",
        data: videoStatusResponse?.data,
      });
    }

    const createdMediaId = uploadSessionResponseData.video_id;

    if (medium.thumbnail_url) {
      await this.#uploadThumbnail({
        thumbnailUrl: medium.thumbnail_url,
        videoId: createdMediaId,
        accessToken: account.access_token,
      });
    }

    const reelBody: {
      video_id: string;
      upload_phase: string;
      video_state: string;
      description: string;
      access_token: string;
      place?: string;
      is_ai_generated?: boolean;
    } = {
      video_id: createdMediaId,
      upload_phase: "finish",
      video_state: "PUBLISHED",
      description: caption,
      access_token: account.access_token,
    };

    if (platformConfig?.location) {
      reelBody.place = platformConfig.location;
    }

    if (platformConfig?.is_ai_generated != null) {
      reelBody.is_ai_generated = platformConfig.is_ai_generated;
    }

    const reelResponse = await axios.post(
      `${this.#baseUrl}/${account.social_provider_user_id}/video_reels`,
      reelBody,
    );

    const reelResponseData = reelResponse.data;

    logger.info("Reel response", { storyResponseData: reelResponseData });

    if (reelResponseData?.error) {
      throw wrapResponseDataError(reelResponseData, "Failed to create reel");
    }

    let status = "processing";
    let statusResponse;
    let attempts = 0;
    const delay = 5000;
    const maxAttempts = 48;

    while (
      !["error", "completed", "complete"].includes(status) &&
      attempts < maxAttempts
    ) {
      statusResponse = await this.#getObjectStatusWithRetry({
        url: `${this.#graphApiUrl}/${createdMediaId}?fields=status`,
        accessToken: account.access_token,
        objectId: createdMediaId,
        label: "reel_finish",
      });

      status = statusResponse.data?.status?.processing_phase?.status;
      attempts++;

      logger.info("Video processing wating", {
        data: statusResponse.data,
        status,
        delay,
        attempts,
      });

      await wait.for({ seconds: delay / 1000 });
    }

    if (status === "error") {
      const errorMessage = statusResponse?.data?.status?.processing_phase?.errors
        ?.map((error: { message?: string }) => error.message)
        .join(", ");
      throw new PlatformApiError(`Failed to process video ${errorMessage}`, {
        message: errorMessage || "Failed to process video",
        data: statusResponse?.data,
      });
    }

    if (platformConfig?.collaborators) {
      logger.info("Adding collaborators");
      for (const collaborator of platformConfig.collaborators) {
        try {
          const collaboratorResponse = await axios.post(
            `${this.#baseUrl}/${createdMediaId}/collaborators`,
            {
              target_id: collaborator,
              access_token: account.access_token,
            },
          );

          logger.info("Added collaborator", {
            data: collaboratorResponse.data,
          });
        } catch (err) {
          logger.error("Error adding collaborator", { error: err.message });
        }
      }
    }

    const feedPostId = await this.#resolveFeedPostId({
      mediaId: createdMediaId,
      accessToken: account.access_token,
    });

    return { id: createdMediaId, feedPostId };
  }

  async #uploadThumbnail({
    thumbnailUrl,
    videoId,
    accessToken,
  }: {
    thumbnailUrl: string;
    videoId: string;
    accessToken: string;
  }) {
    const result = await tasks.triggerAndWait<typeof uploadFacebookThumbnail>(
      "upload-facebook-thumbnail",
      {
        thumbnailUrl,
        videoId,
        accessToken,
        baseUrl: this.#baseUrl,
      },
    );
    if (!result.ok) {
      const error = result.error;
      throw new Error(
        error && typeof error === "object" && "message" in error &&
        typeof error.message === "string"
          ? error.message
          : "Failed to upload Facebook thumbnail",
      );
    }
  }
}
