import { logger, tasks, wait } from "@trigger.dev/sdk";
import type { uploadTikTokVideo } from "../uploads/upload-tiktok-video";
import type { copyMediaToSupabase } from "../../media/copy-media-to-supabase";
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
  TiktokConfiguration,
} from "../post.types";

export class TikTokPostClient extends PostClient {
  #tokenUrl = "https://open.tiktokapis.com/v2/oauth/token/";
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
  #useSupabaseMedia: boolean;

  constructor(
    appCredentials: PlatformAppCredentials,
    useSupabaseMedia = false,
  ) {
    super(appCredentials);

    this.#clientKey = appCredentials.app_id;
    this.#clientSecret = appCredentials.app_secret;
    this.#useSupabaseMedia = useSupabaseMedia;
  }

  async refreshAccessToken(
    account: SocialAccount,
  ): Promise<RefreshTokenResult> {
    const formData = new URLSearchParams();
    formData.append("client_key", this.#clientKey);
    formData.append("client_secret", this.#clientSecret);
    formData.append("grant_type", "refresh_token");
    formData.append("refresh_token", account.refresh_token!);

    this.requests.push({ refreshRequest: { url: this.#tokenUrl } });
    const refreshResponse = await axios.post(this.#tokenUrl, formData, {
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Cache-Control": "no-cache",
      },
    });

    if (refreshResponse.data.error) {
      throw new Error(
        `TikTok API error: ${
          refreshResponse.data.error_description || refreshResponse.data.error
        }`,
      );
    }

    const now = new Date();
    const { access_token, refresh_token, expires_in } = refreshResponse.data;
    const newExpirationDate = new Date(now.getTime() + expires_in * 1000);

    //Set expiration so it refreshes two days early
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
    platformConfig: TiktokConfiguration;
  }): Promise<PostResult> {
    try {
      if (media.length === 0) {
        return {
          post_id: postId,
          provider_connection_id: account.id,
          success: false,
          error_message: "No files provided",
        };
      }

      const creatorInfoResponse = await this.#getCreatorInfo(account);

      const medium = media[0];
      const isVideo = medium.type === "video";

      if (isVideo && platformConfig.photo_cover_index !== undefined) {
        throw new Error(
          "TikTok photo_cover_index is only supported for photo posts",
        );
      }

      let publishId;
      if (isVideo) {
        //Only one video is allowed
        publishId = await this.#processVideo({
          medium,
          caption,
          coverTimestamp: medium.thumbnail_timestamp_ms || undefined,
          account,
          platformData: platformConfig,
          creatorInfoResponse,
        });
      } else {
        publishId = await this.#processImages({
          media,
          caption,
          title: platformConfig?.title,
          account,
          platformData: platformConfig,
          creatorInfoResponse,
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
            status: isProcessing ? "Processing" : "Saved as draft",
            message: isProcessing
              ? "TikTok is still processing this draft after the task timed out. Check with TikTok to confirm its final status."
              : "Content saved as draft in TikTok. Check your TikTok inbox notifications to continue editing and publish.",
            requests: this.requests,
            responses: this.responses,
            username: creatorInfoResponse.data.data.creator_username,
            publish_id: publishId,
          },
          provider_post_url: `https://www.tiktok.com/@${creatorInfoResponse.data.data.creator_username}`,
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
            status: "Processing",
            message:
              "TikTok is still processing this post after the task timed out. Publication could not be confirmed. Check with TikTok to confirm its final status.",
            requests: this.requests,
            responses: this.responses,
            username: creatorInfoResponse.data.data.creator_username,
            publish_id: publishId,
          },
          provider_post_url: `https://www.tiktok.com/@${creatorInfoResponse.data.data.creator_username}`,
          provider_post_id: publicPostId ?? publishId,
        };
      }

      return {
        success: true,
        post_id: postId,
        provider_connection_id: account.id,
        provider_post_id: publicPostId ?? publishId,
        details: {
          status: "Published successfully",
          requests: this.requests,
          responses: this.responses,
          username: creatorInfoResponse.data.data.creator_username,
          publish_id: publishId,
        },
        provider_post_url: `https://www.tiktok.com/@${creatorInfoResponse.data.data.creator_username}`,
      };
    } catch (error) {
      console.error("Error in postToTikTok:", error.message);
      const errorDetails = await this.#getErrorDetails(error);
      const tiktokErrorCode = error.response?.data?.error?.code;

      const errorMessage =
        tiktokErrorCode === "reached_active_user_cap"
          ? "TikTok has temporarily reached its daily cap on new active users for our app (this is a limit TikTok imposes). This resets automatically within 24 hours; please try posting again later or posting as a draft."
          : "Failed to post to TikTok";

      return {
        success: false,
        post_id: postId,
        provider_connection_id: account.id,
        error_message: errorMessage,
        details: {
          error: errorDetails,
          requests: this.requests,
          responses: this.responses,
        },
      };
    }
  }

  #resolvePrivacyLevel({
    platformData,
    creatorInfoResponse,
  }: {
    platformData: TiktokConfiguration;
    creatorInfoResponse: any;
  }): string {
    const requestedLevel =
      this.#privacyLevelMap[platformData.privacy_status ?? "public"] ??
      "PUBLIC_TO_EVERYONE";

    const allowedLevels: string[] | undefined =
      creatorInfoResponse?.data?.data?.privacy_level_options;

    if (allowedLevels?.length && !allowedLevels.includes(requestedLevel)) {
      // The creator's account doesn't support the requested privacy level
      // (e.g. TikTok hides MUTUAL_FOLLOW_FRIENDS/FOLLOWER_OF_CREATOR for some
      // accounts) - fall back to the most restrictive option TikTok will allow.
      return allowedLevels.includes("SELF_ONLY")
        ? "SELF_ONLY"
        : allowedLevels[0];
    }

    return requestedLevel;
  }

  async #getCreatorInfo(account: SocialAccount) {
    this.requests.push({
      creatorRequest:
        "https://open.tiktokapis.com/v2/post/publish/creator_info/query/",
    });

    const response = await axios.post(
      "https://open.tiktokapis.com/v2/post/publish/creator_info/query/",
      {},
      {
        headers: {
          Authorization: `Bearer ${account.access_token}`,
          "Content-Type": "application/json; charset=UTF-8",
        },
      },
    );

    this.responses.push({ creatorResponse: response.data });

    return response;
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

    while (
      (this.#processingStatuses.includes(status) ||
        (waitForPublicPostId &&
          this.#processedStatuses.includes(status) &&
          !publicPostId &&
          publicPostIdAttempts < maxPublicPostIdAttempts)) &&
      attempts < maxAttempts
    ) {
      this.requests.push({
        statusRequest: {
          url: "https://open.tiktokapis.com/v2/post/publish/status/fetch/",
          params: {
            publish_id: publishId,
          },
        },
      });
      const statusResponse = await axios.post<string>(
        "https://open.tiktokapis.com/v2/post/publish/status/fetch/",
        {
          publish_id: publishId,
        },
        {
          headers: {
            Authorization: `Bearer ${account.access_token}`,
            "Content-Type": "application/json; charset=UTF-8",
          },
          transformResponse: [(data) => data],
        },
      );

      const parsedStatusResponse = this.#parsePublishStatusResponse(
        statusResponse.data,
      );

      this.responses.push({ statusResponse: parsedStatusResponse.data });

      status = parsedStatusResponse.data.data.status;
      failReason = parsedStatusResponse.data.data.fail_reason;
      publicPostId = parsedStatusResponse.publicPostId || publicPostId;
      attempts++;

      logger.info("TikTok publish status response", {
        publishId,
        status,
        publicPostId,
        attempt: attempts,
        response: parsedStatusResponse.data,
      });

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

  #parsePublishStatusResponse(responseText: string) {
    const publicPostIds = this.#extractPublicPostIds(responseText);
    const data = JSON.parse(responseText);

    return {
      data,
      publicPostId: publicPostIds[0],
    };
  }

  #extractPublicPostIds(responseText: string): string[] {
    const idsArrayMatch = responseText.match(
      /"publicaly_available_post_id"\s*:\s*\[([^\]]*)\]/,
    );

    if (!idsArrayMatch) return [];

    const ids: string[] = [];
    const itemPattern = /"([^"\\]*(?:\\.[^"\\]*)*)"|(-?\d+)/g;
    let itemMatch: RegExpExecArray | null;

    while ((itemMatch = itemPattern.exec(idsArrayMatch[1])) !== null) {
      ids.push(itemMatch[1] ?? itemMatch[2]);
    }

    return ids;
  }

  async #getPublishId({
    postUrl,
    payload,
    account,
  }: {
    postUrl: string;
    payload: any;
    account: SocialAccount;
  }): Promise<{ publishId: string; uploadUrl?: string }> {
    this.requests.push({
      publishIdRequest: {
        postUrl: postUrl,
        payload: payload,
      },
    });

    const initResponse = await axios.post(postUrl, payload, {
      headers: {
        Authorization: `Bearer ${account.access_token}`,
        "Content-Type": "application/json; charset=UTF-8",
      },
    });

    this.responses.push({
      publishIdResponse: initResponse.data,
    });

    const { publish_id, upload_url } = initResponse.data.data;

    return { publishId: publish_id, uploadUrl: upload_url };
  }

  async #processVideo({
    medium,
    caption,
    coverTimestamp,
    account,
    platformData,
    creatorInfoResponse,
  }: {
    medium: PostMedia;
    caption: string;
    platformData: TiktokConfiguration;
    coverTimestamp: number | undefined;
    account: SocialAccount;
    creatorInfoResponse: any;
  }) {
    const postInfo = platformData?.is_draft
      ? {
          title: caption,
          video_cover_timestamp_ms: coverTimestamp ? coverTimestamp : undefined,
          is_aigc:
            platformData?.is_ai_generated === undefined
              ? false
              : platformData.is_ai_generated,
        }
      : {
          title: caption,
          privacy_level: this.#resolvePrivacyLevel({
            platformData,
            creatorInfoResponse,
          }),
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
          video_cover_timestamp_ms: coverTimestamp ? coverTimestamp : undefined,
          brand_content_toggle:
            platformData.disclose_branded_content === undefined
              ? false
              : platformData.disclose_branded_content,
          brand_organic_toggle:
            platformData.disclose_your_brand === undefined
              ? false
              : platformData.disclose_your_brand,
          is_aigc:
            platformData.is_ai_generated === undefined
              ? false
              : platformData.is_ai_generated,
        };
    const result = await tasks.triggerAndWait<typeof uploadTikTokVideo>(
      "upload-tiktok-video",
      {
        url: await this.#getUploadUrl(medium.url),
        accessToken: account.access_token,
        postUrl: platformData?.is_draft
          ? "https://open.tiktokapis.com/v2/post/publish/inbox/video/init/"
          : "https://open.tiktokapis.com/v2/post/publish/video/init/",
        initBody: { post_info: postInfo },
      },
    );
    if (!result.ok) {
      throw new Error("Failed to upload TikTok video", { cause: result.error });
    }
    this.requests.push(...result.output.requests);
    this.responses.push(...result.output.responses);
    if (!result.output.success) {
      throw Object.assign(
        new Error(result.output.error.message),
        result.output.error,
      );
    }
    return result.output.publishId;
  }

  async #processImages({
    media,
    caption,
    title,
    account,
    platformData,
    creatorInfoResponse,
  }: {
    media: PostMedia[];
    caption: string;
    title: string | undefined;
    account: SocialAccount;
    platformData: TiktokConfiguration;
    creatorInfoResponse: any;
  }) {
    const allowedMedia = media.slice(0, this.#maxItems);
    const outgoingPhotos = allowedMedia.filter(
      (medium) => medium.type !== "video",
    );
    const coverIndex =
      platformData.photo_cover_index === undefined
        ? 0
        : platformData.photo_cover_index;
    if (
      !Number.isInteger(coverIndex) ||
      coverIndex < 0 ||
      coverIndex >= outgoingPhotos.length
    ) {
      throw new Error(
        `TikTok photo_cover_index must be an integer between 0 and ${outgoingPhotos.length - 1} for the final outgoing photo list`,
      );
    }
    if (
      platformData.is_ai_generated !== undefined &&
      typeof platformData.is_ai_generated !== "boolean"
    ) {
      throw new Error("TikTok is_ai_generated must be a boolean");
    }

    // Get signed URLs for all images
    const photoUrls = [];
    for (const medium of outgoingPhotos) {
      const signedUrl = await this.#transformImage(medium);
      photoUrls.push(await this.#getUploadUrl(signedUrl));
    }

    const { publishId } = await this.#getPublishId({
      postUrl: "https://open.tiktokapis.com/v2/post/publish/content/init/",
      payload: {
        post_info: {
          title: (title ?? "").slice(0, this.#titleLength),
          description: caption,
          ...(platformData.is_draft
            ? {}
            : {
                privacy_level: this.#resolvePrivacyLevel({
                  platformData,
                  creatorInfoResponse,
                }),
                disable_comment:
                  platformData.allow_comment === undefined
                    ? false
                    : !platformData.allow_comment,
                auto_add_music:
                  platformData.auto_add_music === undefined
                    ? true
                    : platformData.auto_add_music,
                brand_content_toggle:
                  platformData.disclose_branded_content === undefined
                    ? false
                    : platformData.disclose_branded_content,
                brand_organic_toggle:
                  platformData.disclose_your_brand === undefined
                    ? false
                    : platformData.disclose_your_brand,
              }),
        },
        source_info: {
          source: "PULL_FROM_URL",
          photo_cover_index: coverIndex,
          photo_images: photoUrls,
        },
        post_mode: platformData?.is_draft ? "MEDIA_UPLOAD" : "DIRECT_POST",
        media_type: "PHOTO",
        ...(platformData.is_ai_generated === undefined
          ? {}
          : { is_aigc: platformData.is_ai_generated }),
      },
      account,
    });

    return publishId;
  }

  async #getUploadUrl(url: string): Promise<string> {
    if (!this.#useSupabaseMedia) return url;

    // White-label apps have verified the legacy Supabase URL prefix, not R2.
    const result = await tasks.triggerAndWait<typeof copyMediaToSupabase>(
      "copy-media-to-supabase",
      { url },
    );
    if (!result.ok) {
      throw new Error("Failed to copy TikTok media to Supabase");
    }
    return result.output;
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
      platform: "tiktok",
    });
    if (!result.ok) {
      throw new Error("Failed to transform TikTok image");
    }
    return result.output.url;
  }
}
