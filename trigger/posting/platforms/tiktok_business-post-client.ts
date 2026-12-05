import { wait } from "@trigger.dev/sdk";
import { triggerImageTransform } from "../../media/trigger-image-transform";
import { PostClient } from "../post-client";
import axios from "axios";
import { shouldSkipProcessing } from "../image-processing-utils";
import {
  PlatformAppCredentials,
  PostMedia,
  PostResult,
  RefreshTokenResult,
  SocialAccount,
  TiktokBusinessConfiguration,
  TikTokBusinessMusicSoundInfo,
} from "../post.types";

export class TikTokBusinessPostClient extends PostClient {
  #tokenUrl =
    "https://business-api.tiktok.com/open_api/v1.3/tt_user/oauth2/refresh_token/";
  #processingStatuses = [
    "PROCESSING",
    "PROCESSING_DOWNLOAD",
    "PROCESSING_UPLOAD",
  ];
  #processedStatuses = [
    "PUBLISH_COMPLETE",
    "PUBLISH_SUCCESS",
    "SEND_TO_USER_INBOX",
  ];
  #maxItems = 32;
  #titleLength = 85;
  #privacyLevelMap: Record<string, string> = {
    public: "PUBLIC_TO_EVERYONE",
    private: "SELF_ONLY",
    followers: "FOLLOWER_OF_CREATOR",
    friends: "MUTUAL_FOLLOW_FRIENDS",
  };
  #clientKey: string;
  #clientSecret: string;
  #maxRequestRetries = 3;
  #requestRetryInitialDelayMs = 2000;
  #maxRequestRetryDelayMs = 15000;

  constructor(appCredentials: PlatformAppCredentials) {
    super(appCredentials);

    this.#clientKey = appCredentials.app_id;
    this.#clientSecret = appCredentials.app_secret;
  }

  async refreshAccessToken(
    account: SocialAccount,
  ): Promise<RefreshTokenResult> {
    const refreshRequestBody = {
      client_id: this.#clientKey,
      client_secret: this.#clientSecret,
      grant_type: "refresh_token",
      refresh_token: account.refresh_token,
    };

    const refreshData = await this.#withTikTokRetry({
      operation: "refreshing business access token",
      run: async (attempt) => {
        this.requests.push({
          refreshRequest: { url: this.#tokenUrl },
          attempt,
        });

        const refreshResponse = await axios.post(
          this.#tokenUrl,
          refreshRequestBody,
          {
            headers: {
              "Content-Type": "application/json",
            },
          },
        );

        if (refreshResponse.data.code !== 0) {
          const refreshError = new Error(
            `TikTok API error: ${refreshResponse.data.message}`,
          );
          (refreshError as any).retryable = this.#isRetryableTikTokApiError({
            code: refreshResponse.data.code,
            message: refreshResponse.data.message,
          });
          throw refreshError;
        }

        return refreshResponse.data;
      },
    });

    const { access_token, refresh_token, expires_in } = refreshData.data;

    const newExpirationDate = new Date(Date.now() + expires_in * 1000);

    // Set expiration so it refreshes two days early.
    newExpirationDate.setDate(newExpirationDate.getDate() - 2);

    return {
      access_token,
      refresh_token,
      expires_at: newExpirationDate.toISOString(),
    };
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
    platformConfig: TiktokBusinessConfiguration;
  }): Promise<PostResult> {
    let audioIgnoredReason: string | undefined;
    try {
      if (platformConfig?.music_sound_info !== undefined) {
        const isPhotoPost =
          media.length > 0 && media.every((item) => item.type === "image");
        const isSingleVideo = media.length === 1 && media[0].type === "video";
        if ((!isSingleVideo && !isPhotoPost) || platformConfig.is_draft) {
          // Continue normal publishing when the selected audio cannot be applied.
          audioIgnoredReason =
            "Audio selection requires a single video or photo post published directly, not mixed media or drafts";
          platformConfig = { ...platformConfig, music_sound_info: undefined };
        } else {
          this.#buildMusicSoundInfo(
            platformConfig.music_sound_info,
            isPhotoPost,
          );
        }
      }
      if (media.length === 0) {
        return {
          post_id: postId,
          provider_connection_id: account.id,
          success: false,
          error_message: "No files provided",
          ...(audioIgnoredReason && {
            details: { audio_ignored_reason: audioIgnoredReason },
          }),
        };
      }

      this.#validatePublishingOptions(platformConfig, media);
      const creatorInfoResponse = await this.#getCreatorInfo(account);

      const medium = media[0];
      const isVideo = medium.type === "video";

      let publishId;
      if (isVideo) {
        //Only one video is allowed
        publishId = await this.#processVideo({
          medium,
          caption,
          coverTimestamp: medium.thumbnail_timestamp_ms || undefined,
          account,
          platformData: platformConfig,
        });
      } else {
        publishId = await this.#processImages({
          media,
          caption,
          title: platformConfig?.title,
          account,
          platformData: platformConfig,
        });
      }

      const { status, failReason, publicPostId } = await this.#getPublishStatus(
        {
          publishId,
          account,
          waitForPublicPostId: !platformConfig?.is_draft,
        },
      );

      if (
        (!this.#processedStatuses.includes(status) &&
          !this.#processingStatuses.includes(status)) ||
        (!platformConfig?.is_draft && status === "SEND_TO_USER_INBOX")
      ) {
        return {
          success: false,
          post_id: postId,
          provider_connection_id: account.id,
          error_message: `TikTok publication could not be confirmed. Status: ${status}.${
            failReason ? ` Fail reason: ${failReason}` : ""
          }`,
          details: {
            ...(audioIgnoredReason && {
              audio_ignored_reason: audioIgnoredReason,
            }),
            status,
            fail_reason: failReason,
            publish_id: publishId,
            requests: this.requests,
            responses: this.responses,
          },
          provider_post_id: publicPostId ?? publishId,
        };
      }

      if (platformConfig?.is_draft) {
        const isProcessing = this.#processingStatuses.includes(status);

        return {
          success: !isProcessing,
          post_id: postId,
          provider_connection_id: account.id,
          error_message: isProcessing
            ? "TikTok is still processing this draft after the task timed out. Check with TikTok to confirm its final status."
            : undefined,
          details: {
            ...(audioIgnoredReason && {
              audio_ignored_reason: audioIgnoredReason,
            }),
            status: isProcessing ? "Processing" : "Saved as draft",
            message: isProcessing
              ? "TikTok is still processing this draft after the task timed out. Check with TikTok to confirm its final status."
              : "Content saved as draft in TikTok. Check your TikTok inbox notifications to continue editing and publish.",
            requests: this.requests,
            responses: this.responses,
            username: creatorInfoResponse.data.data.username,
            publish_id: publishId,
          },
          provider_post_url: `https://www.tiktok.com/@${creatorInfoResponse.data.data.username}`,
          provider_post_id: publishId,
        };
      }

      if (this.#processingStatuses.includes(status)) {
        return {
          success: false,
          post_id: postId,
          provider_connection_id: account.id,
          error_message:
            "TikTok is still processing this post after the task timed out. Publication could not be confirmed. Check with TikTok to confirm its final status.",
          details: {
            ...(audioIgnoredReason && {
              audio_ignored_reason: audioIgnoredReason,
            }),
            status: "Processing",
            message:
              "TikTok is still processing this post after the task timed out. Publication could not be confirmed. Check with TikTok to confirm its final status.",
            requests: this.requests,
            responses: this.responses,
            username: creatorInfoResponse.data.data.username,
            publish_id: publishId,
          },
          provider_post_url: `https://www.tiktok.com/@${creatorInfoResponse.data.data.username}`,
          provider_post_id: publicPostId ?? publishId,
        };
      }

      return {
        success: true,
        post_id: postId,
        provider_connection_id: account.id,
        provider_post_id: publicPostId ?? publishId,
        details: {
          ...(audioIgnoredReason && {
            audio_ignored_reason: audioIgnoredReason,
          }),
          status: "Published successfully",
          requests: this.requests,
          responses: this.responses,
          username: creatorInfoResponse.data.data.username,
          publish_id: publishId,
        },
        provider_post_url: `https://www.tiktok.com/@${creatorInfoResponse.data.data.username}`,
      };
    } catch (error) {
      console.error("Error in postToTikTok:", error.message);
      const errorDetails = await this.#getErrorDetails(error);

      return {
        success: false,
        post_id: postId,
        provider_connection_id: account.id,
        error_message: "Failed to post to TikTok",
        details: {
          ...(audioIgnoredReason && {
            audio_ignored_reason: audioIgnoredReason,
          }),
          error: errorDetails,
          requests: this.requests,
          responses: this.responses,
        },
      };
    }
  }

  async #getCreatorInfo(account: SocialAccount) {
    const creatorInfoUrl =
      "https://business-api.tiktok.com/open_api/v1.3/business/get/";

    return await this.#withTikTokRetry({
      operation: "fetching business creator info",
      run: async (attempt) => {
        this.requests.push({
          creatorRequest: creatorInfoUrl,
          attempt,
        });

        const response = await axios.get(
          `${creatorInfoUrl}?business_id=${account.social_provider_user_id}&fields=["username"]`,
          {
            headers: {
              "Access-Token": `${account.access_token}`,
            },
          },
        );

        this.responses.push({ creatorResponse: response.data, attempt });

        if (response.data.code !== 0) {
          const creatorInfoError = new Error(
            `Failed to fetch business creator info: ${response.data.message}`,
          );
          (creatorInfoError as any).retryable = this.#isRetryableTikTokApiError(
            {
              code: response.data.code,
              message: response.data.message,
            },
          );
          throw creatorInfoError;
        }

        return response;
      },
    });
  }

  async #getPublishStatus({
    publishId,
    account,
    waitForPublicPostId = false,
  }: {
    publishId: string;
    account: SocialAccount;
    waitForPublicPostId?: boolean;
  }) {
    let status = "PROCESSING";
    let failReason;
    let publicPostId: string | undefined;
    let attempts = 0;
    let publicPostIdAttempts = 0;
    const initialDelayMs = 5000;
    const maxAttempts = 15;
    const maxPublicPostIdAttempts = 3;

    const statusUrl =
      "https://business-api.tiktok.com/open_api/v1.3/business/publish/status/";
    while (
      (this.#processingStatuses.includes(status) ||
        (waitForPublicPostId &&
          this.#processedStatuses.includes(status) &&
          !publicPostId &&
          publicPostIdAttempts < maxPublicPostIdAttempts)) &&
      attempts < maxAttempts
    ) {
      const parsedStatusResponse = await this.#withTikTokRetry({
        operation: "fetching publish status",
        run: async (requestAttempt) => {
          this.requests.push({
            statusRequest: {
              url: statusUrl,
              params: {
                publish_id: publishId,
              },
            },
            attempt: attempts + 1,
            requestAttempt,
          });

          const statusResponse = await axios.get<string>(
            `${statusUrl}?business_id=${account.social_provider_user_id}&publish_id=${publishId}`,
            {
              headers: {
                "Access-Token": `${account.access_token}`,
              },
              transformResponse: [(data) => data],
            },
          );

          const parsedResponse = JSON.parse(statusResponse.data);

          this.responses.push({
            statusResponse: parsedResponse,
            attempt: attempts + 1,
            requestAttempt,
          });

          if (parsedResponse.code !== 0) {
            const statusError = new Error(
              `Failed to fetch publish status: ${parsedResponse.message}`,
            );
            (statusError as any).retryable = this.#isRetryableTikTokApiError({
              code: parsedResponse.code,
              message: parsedResponse.message,
            });
            throw statusError;
          }

          return parsedResponse;
        },
      });

      status = parsedStatusResponse.data.status;
      failReason = parsedStatusResponse.data.reason;
      publicPostId = parsedStatusResponse.data.post_ids?.[0] || publicPostId;
      attempts++;

      if (
        status === "FAILED" &&
        this.#isRetryableTikTokApiError({ reason: failReason }) &&
        attempts < maxAttempts
      ) {
        const delay = this.#getRetryDelayMs(attempts);
        console.warn(
          `TikTok Business status check returned retryable failure reason (${failReason}). Retrying in ${
            delay / 1000
          } seconds...`,
        );

        status = "PROCESSING";
        await wait.for({ seconds: delay / 1000 });
        continue;
      }

      const waitingForPublicPostId =
        waitForPublicPostId &&
        this.#processedStatuses.includes(status) &&
        !publicPostId;

      if (waitingForPublicPostId) {
        publicPostIdAttempts++;
      }

      if (
        (this.#processingStatuses.includes(status) ||
          (waitingForPublicPostId &&
            publicPostIdAttempts < maxPublicPostIdAttempts)) &&
        attempts < maxAttempts
      ) {
        const delay = waitingForPublicPostId
          ? initialDelayMs
          : initialDelayMs * Math.pow(1.5, attempts - 1);
        await wait.for({ seconds: delay / 1000 });
      }
    }

    return { status, failReason, publicPostId };
  }

  async #getPublishId({
    postUrl,
    payload,
    account,
  }: {
    postUrl: string;
    payload: any;
    account: SocialAccount;
  }) {
    return await this.#withTikTokRetry({
      operation: "publishing media",
      run: async (attempt) => {
        this.requests.push({
          publishIdRequest: {
            postUrl: postUrl,
            payload: payload,
          },
          attempt,
        });

        const initResponse = await axios.post(postUrl, payload, {
          headers: {
            "Access-Token": `${account.access_token}`,
            "Content-Type": "application/json",
          },
        });

        this.responses.push({
          publishIdResponse: initResponse.data,
          attempt,
        });

        if (initResponse.data.code !== 0) {
          const publishError = new Error(
            `Failed to publish media: ${initResponse.data.message}`,
          );
          (publishError as any).retryable = this.#isRetryableTikTokApiError({
            code: initResponse.data.code,
            message: initResponse.data.message,
          });
          throw publishError;
        }

        const { share_id } = initResponse.data.data;

        return share_id;
      },
    });
  }

  async #withTikTokRetry<T>({
    operation,
    run,
    maxAttempts = this.#maxRequestRetries,
  }: {
    operation: string;
    run: (attempt: number) => Promise<T>;
    maxAttempts?: number;
  }): Promise<T> {
    let lastError: any;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await run(attempt);
      } catch (error) {
        lastError = error;

        const shouldRetry =
          this.#isRetryableRequestError(error) ||
          this.#shouldFallbackRetryUnknownError({
            error,
            attempt,
            maxAttempts,
          });

        if (!shouldRetry || attempt === maxAttempts) {
          throw error;
        }

        const delayMs = this.#getRetryDelayMs(attempt);

        console.warn(
          `TikTok Business ${operation} failed on attempt ${attempt}/${maxAttempts}. Retrying in ${
            delayMs / 1000
          } seconds...`,
        );

        await wait.for({ seconds: delayMs / 1000 });
      }
    }

    throw lastError;
  }

  #getRetryDelayMs(attempt: number): number {
    return Math.min(
      this.#requestRetryInitialDelayMs * Math.pow(2, attempt - 1),
      this.#maxRequestRetryDelayMs,
    );
  }

  #isRetryableRequestError(error: any): boolean {
    if (error?.retryable === true) {
      return true;
    }

    const statusCode = error?.response?.status;
    if ([429, 500, 502, 503, 504].includes(statusCode)) {
      return true;
    }

    const axiosCode = error?.code;
    if (
      [
        "ECONNABORTED",
        "ECONNRESET",
        "ETIMEDOUT",
        "EAI_AGAIN",
        "ENOTFOUND",
      ].includes(axiosCode)
    ) {
      return true;
    }

    const message = String(error?.message ?? "").toLowerCase();
    if (
      message.includes("please try again later") ||
      message.includes("bad gateway") ||
      message.includes("timeout") ||
      message.includes("socket hang up")
    ) {
      return true;
    }

    return false;
  }

  #shouldFallbackRetryUnknownError({
    error,
    attempt,
    maxAttempts,
  }: {
    error: any;
    attempt: number;
    maxAttempts: number;
  }): boolean {
    if (attempt !== 1 || maxAttempts < 2) {
      return false;
    }

    const hasRetryableFlag = error?.retryable !== undefined;
    const hasHttpStatus = typeof error?.response?.status === "number";
    const hasAxiosCode = typeof error?.code === "string";
    const hasTikTokApiCode = typeof error?.response?.data?.code === "number";

    return (
      !hasRetryableFlag && !hasHttpStatus && !hasAxiosCode && !hasTikTokApiCode
    );
  }

  #isRetryableTikTokApiError({
    code,
    message,
    reason,
  }: {
    code?: number;
    message?: string;
    reason?: string;
  }): boolean {
    if (code === 51065) {
      return true;
    }

    const normalizedMessage = String(message ?? "").toLowerCase();
    if (normalizedMessage.includes("please try again later")) {
      return true;
    }

    const normalizedReason = String(reason ?? "").toLowerCase();
    if (
      [
        "photo_pull_failed",
        "video_pull_failed",
        "photo_download_failed",
        "video_download_failed",
      ].includes(normalizedReason)
    ) {
      return true;
    }

    return false;
  }

  async #processVideo({
    medium,
    caption,
    coverTimestamp,
    account,
    platformData,
  }: {
    medium: PostMedia;
    caption: string;
    platformData: TiktokBusinessConfiguration;
    coverTimestamp: number | undefined;
    account: SocialAccount;
  }) {
    // Get the signed URL for the file
    const signedUrl = await this.getSignedUrlForFile(medium);

    return await this.#getPublishId({
      postUrl:
        "https://business-api.tiktok.com/open_api/v1.3/business/video/publish/",
      payload: {
        business_id: account.social_provider_user_id,
        video_url: signedUrl,
        custom_thumbnail_url: medium.thumbnail_url,
        post_info: {
          caption,
          ...this.#buildLocation(platformData),
          ...(platformData?.music_sound_info !== undefined && {
            music_sound_info: this.#buildMusicSoundInfo(
              platformData.music_sound_info,
            ),
          }),
          upload_to_draft: platformData?.is_draft ? true : undefined,
          disable_duet:
            platformData.allow_duet === undefined
              ? false
              : !platformData.allow_duet,
          disable_comment:
            platformData.allow_comment === undefined
              ? false
              : !platformData.allow_comment,
          disable_stitch:
            platformData.allow_stitch === undefined
              ? false
              : !platformData.allow_stitch,
          thumbnail_offset: coverTimestamp ? coverTimestamp : undefined,
          is_branded_content:
            platformData.disclose_branded_content === undefined
              ? false
              : platformData.disclose_branded_content,
          is_brand_organic:
            platformData.disclose_your_brand === undefined
              ? false
              : platformData.disclose_your_brand,
          is_ai_generated:
            platformData.is_ai_generated === undefined
              ? false
              : platformData.is_ai_generated,
        },
      },
      account,
    });
  }

  #buildMusicSoundInfo(
    audio: TikTokBusinessMusicSoundInfo,
    isPhotoPost = false,
  ): TikTokBusinessMusicSoundInfo {
    if (!audio || typeof audio !== "object" || Array.isArray(audio)) {
      throw new Error("music_sound_info must be an object");
    }
    if (
      typeof audio.music_sound_id !== "string" ||
      !audio.music_sound_id.trim()
    ) {
      throw new Error("music_sound_id must be a non-empty string");
    }
    // Photo publishing supports only the ID, not video volumes or clip offsets.
    if (isPhotoPost) return { music_sound_id: audio.music_sound_id };
    for (const field of [
      "music_sound_volume",
      "video_original_sound_volume",
    ] as const) {
      const volume = audio[field];
      if (volume === undefined) continue;
      if (
        typeof volume !== "number" ||
        !Number.isInteger(volume) ||
        volume < 0 ||
        volume > 100
      ) {
        throw new Error(`${field} must be an integer between 0 and 100`);
      }
    }
    for (const field of ["music_sound_start", "music_sound_end"] as const) {
      const value = audio[field];
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
        throw new Error(
          `${field} must be a nonnegative integer in milliseconds`,
        );
      }
    }
    if (
      audio.music_sound_end !== undefined &&
      audio.music_sound_end <= (audio.music_sound_start ?? 0)
    ) {
      throw new Error("music_sound_end must exceed music_sound_start");
    }
    return {
      music_sound_id: audio.music_sound_id,
      music_sound_volume:
        audio.music_sound_volume === undefined ? 50 : audio.music_sound_volume,
      ...(audio.music_sound_start !== undefined && {
        music_sound_start: audio.music_sound_start,
      }),
      ...(audio.music_sound_end !== undefined && {
        music_sound_end: audio.music_sound_end,
      }),
      ...(audio.video_original_sound_volume !== undefined && {
        video_original_sound_volume: audio.video_original_sound_volume,
      }),
    };
  }

  #validatePublishingOptions(
    config: TiktokBusinessConfiguration,
    media: PostMedia[],
  ) {
    const isVideo = media[0].type === "video";
    if (config.photo_cover_index !== undefined) {
      const photoCount = media
        .slice(0, this.#maxItems)
        .filter((item) => item.type !== "video").length;
      if (
        isVideo ||
        !Number.isInteger(config.photo_cover_index) ||
        config.photo_cover_index < 0 ||
        config.photo_cover_index >= photoCount
      ) {
        throw new Error(
          "photo_cover_index must be a zero-based integer within the final photo list; photos only",
        );
      }
    }
    if (
      isVideo &&
      !config.is_draft &&
      config.privacy_status !== undefined &&
      config.privacy_status !== "public"
    ) {
      throw new Error(
        "TikTok Business direct video publishing supports only public privacy_status",
      );
    }
    for (const field of ["location_id", "location_name"] as const) {
      if (
        config[field] !== undefined &&
        (typeof config[field] !== "string" || !config[field].trim())
      ) {
        throw new Error(`${field} must be a non-empty string`);
      }
    }
    if (
      config.location_id !== undefined ||
      config.location_name !== undefined
    ) {
      if (!config.location_id || !config.location_name) {
        throw new Error(
          "location_id and location_name must be provided together",
        );
      }
      if (
        config.is_draft ||
        !(
          media.every((item) => item.type === "image") ||
          (media.length === 1 && isVideo)
        )
      ) {
        throw new Error(
          "Location tags require a single video or photo post published directly, not mixed media or drafts",
        );
      }
    }
  }

  #buildLocation(config: TiktokBusinessConfiguration) {
    return config.location_id !== undefined
      ? { location_id: config.location_id, location_name: config.location_name }
      : {};
  }

  async #processImages({
    media,
    caption,
    title,
    account,
    platformData,
  }: {
    media: PostMedia[];
    caption: string;
    title: string | undefined;
    account: SocialAccount;
    platformData: TiktokBusinessConfiguration;
  }) {
    const allowedMedia = media.slice(0, this.#maxItems);

    // Get signed URLs for all images
    const photoUrls = [];
    for (const medium of allowedMedia) {
      if (medium.type === "video") continue;

      const signedUrl = await this.#transformImage(medium);
      photoUrls.push(signedUrl);
    }

    return await this.#getPublishId({
      postUrl:
        "https://business-api.tiktok.com/open_api/v1.3/business/photo/publish/",
      payload: {
        business_id: account.social_provider_user_id,
        photo_images: photoUrls,
        photo_cover_index: platformData.photo_cover_index ?? 0,
        post_info: {
          ...this.#buildLocation(platformData),
          title: (title ?? "").slice(0, this.#titleLength),
          caption,
          ...(platformData?.music_sound_info !== undefined && {
            music_sound_info: this.#buildMusicSoundInfo(
              platformData.music_sound_info,
              true,
            ),
          }),
          is_draft: platformData?.is_draft ? true : undefined,
          privacy_level:
            this.#privacyLevelMap[platformData.privacy_status ?? "public"] ??
            "PUBLIC_TO_EVERYONE",
          disable_comment:
            platformData.allow_comment === undefined
              ? false
              : !platformData.allow_comment,
          auto_add_music:
            platformData.music_sound_info !== undefined
              ? false
              : platformData.auto_add_music === undefined
                ? true
                : platformData.auto_add_music,
          ...(platformData.is_ai_generated === true && {
            is_ai_generated: true,
          }),
          is_branded_content:
            platformData.disclose_branded_content === undefined
              ? false
              : platformData.disclose_branded_content,
          is_brand_organic:
            platformData.disclose_your_brand === undefined
              ? false
              : platformData.disclose_your_brand,
        },
      },
      account,
    });
  }

  async #getErrorDetails(error: any) {
    return {
      message: error.message,
      response: error.response
        ? {
            data: error.response.data,
            status: error.response.status,
            headers: error.response.headers,
          }
        : "No response data",
      request: error.request
        ? {
            method: error.request.method,
            url: error.request.path,
          }
        : "No request data",
    };
  }

  async #transformImage(medium: PostMedia): Promise<string> {
    const signedUrl = await this.getSignedUrlForFile(medium);

    if (shouldSkipProcessing(medium)) {
      return signedUrl;
    }

    const result = await triggerImageTransform({
      url: signedUrl,
      mediumId: medium.id,
      postId: medium.postId,
      stored: medium.stored,
      mediaProcessingBackend: medium.mediaProcessingBackend,
      platform: "tiktok_business",
    });
    if (!result.ok) {
      throw new Error("Failed to transform TikTok Business image");
    }
    return result.output.url;
  }
}
