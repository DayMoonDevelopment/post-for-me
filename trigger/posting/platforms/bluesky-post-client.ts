import { PostClient } from "../post-client";
import { AtpAgent, RichText, jsonToLex } from "@atproto/api";
import type {
  BlobRef,
  AppBskyVideoDefs,
  AppBskyFeedPost,
  AppBskyEmbedVideo,
  AppBskyEmbedExternal,
  ComAtprotoRepoApplyWrites,
  $Typed,
} from "@atproto/api";
import { TID } from "@atproto/common-web";
import {
  validateBlueskyConfiguration,
  validateBlueskyMedia,
} from "../bluesky-configuration";
import type { BlueskyConfiguration } from "../post.types";
import type {
  uploadBlueskyCaptions,
  uploadBlueskyExternalCard,
  uploadBlueskyImage,
  uploadBlueskyLinkPreview,
} from "../uploads/upload-bluesky-media";
import { triggerImageTransform } from "../../media/trigger-image-transform";
import type { uploadBlueskyVideo } from "../uploads/upload-bluesky-video";
import { shouldSkipProcessing } from "../image-processing-utils";
import type {
  PlatformAppCredentials,
  PostMedia,
  PostResult,
  RefreshTokenResult,
  SocialAccount,
} from "../post.types";
import { logger, tasks, wait } from "@trigger.dev/sdk/v3";

export class BlueskyPostClient extends PostClient {
  #agent: AtpAgent;
  #charLimit = 300;
  #videoStatusMaxAttempts = 30;
  #videoStatusInitialDelayMs = 5000;
  #videoStatusRetryBackoffMultiplier = 1.5;
  #maxRetryDelayMs = 60000;

  constructor(appCredentials: PlatformAppCredentials) {
    super(appCredentials);
    this.#agent = new AtpAgent({
      service: "https://bsky.social",
    });
  }

  async refreshAccessToken(
    account: SocialAccount,
  ): Promise<RefreshTokenResult> {
    try {
      this.requests.push({ refreshRequest: "Resuming Session" });
      await this.#agent.resumeSession({
        accessJwt: account.access_token,
        refreshJwt: account.refresh_token!,
        handle: account.social_provider_user_name!,
        did: account.social_provider_user_id,
        active: true,
      });

      this.responses.push({ refreshResponse: "Resumed Session" });
      return {
        access_token: account.access_token,
        refresh_token: account.refresh_token,
        expires_at: new Date(account.access_token_expires_at!).toISOString(),
      };
    } catch (error: any) {
      console.error("Failed to resume session", error.message);
      await this.#agent.login({
        identifier: account.social_provider_user_name!,
        password: account.social_provider_metadata.bluesky_app_password!,
      });

      this.responses.push({ refreshResponse: "New Session Created" });
      return {
        access_token: this.#agent.session?.accessJwt,
        refresh_token: this.#agent.session?.refreshJwt,
        expires_at: new Date(
          Date.now() + 1000 * 60 * 60 * 24 * 365,
        ).toISOString(),
      };
    }
  }

  async post({
    postId,
    account,
    caption,
    media,
    platformConfig = {},
  }: {
    postId: string;
    account: SocialAccount;
    caption: string;
    media: PostMedia[];
    platformConfig?: BlueskyConfiguration;
  }): Promise<PostResult> {
    try {
      const errors = [
        ...validateBlueskyConfiguration(platformConfig),
        ...validateBlueskyMedia(platformConfig, media),
      ];
      if (errors.length) throw new Error(errors.join("; "));
      const trimmedCaption = caption.slice(0, this.#charLimit);

      // Create a new RichText instance with the caption
      const rt = new RichText({ text: trimmedCaption });
      await rt.detectFacets(this.#agent);

      let embed: AppBskyFeedPost.Record["embed"];

      switch (true) {
        case media.length == 1: {
          const medium = media[0];
          if (medium.type == "video") {
            const processVideo = await this.#processVideo({
              medium,
            });

            embed = {
              $type: "app.bsky.embed.video",
              ...processVideo,
              ...(medium.alt_text != null ? { alt: medium.alt_text } : {}),
              ...(platformConfig.video_captions !== undefined
                ? {
                    captions: await this.#uploadCaptions(
                      platformConfig.video_captions,
                    ),
                  }
                : {}),
            };

            break;
          }
          const processedMedia = await this.#processImages({
            caption: trimmedCaption,
            media,
          });
          if (processedMedia.length > 0) {
            embed = {
              $type: "app.bsky.embed.images",
              images: processedMedia,
            };
          }
          break;
        }
        case media.length > 1: {
          const processedMedia = await this.#processImages({
            caption: trimmedCaption,
            media,
          });
          if (processedMedia.length > 0) {
            embed =
              processedMedia.length > 4
                ? {
                    $type: "app.bsky.embed.gallery",
                    items: processedMedia.map((image) => ({
                      $type: "app.bsky.embed.gallery#image" as const,
                      ...image,
                    })),
                  }
                : {
                    $type: "app.bsky.embed.images",
                    images: processedMedia,
                  };
          }
          break;
        }
        default: {
          if (platformConfig.external !== undefined) {
            const result = await tasks.triggerAndWait<
              typeof uploadBlueskyExternalCard
            >("upload-bluesky-external-card", {
              card: platformConfig.external,
              service: this.#agent.dispatchUrl.toString(),
              session: this.#agent.session!,
            });
            if (!result.ok)
              throw new Error("Failed to upload Bluesky external card", {
                cause: result.error,
              });
            embed = jsonToLex(
              result.output,
            ) as $Typed<AppBskyEmbedExternal.Main>;
            break;
          }
          // A quote without explicit media must not pick up an unrelated scraped URL card.
          if (platformConfig.quote) break;
          const urlRegex = /(https?:\/\/[^\s]+)/g;
          const matches = [...trimmedCaption.matchAll(urlRegex)];

          if (matches.length > 0) {
            const embedUrl = matches[0][0].replace(/[.,;!?)]+$/, "");
            embed = await this.#fetchEmbedCard(embedUrl);
          }
          break;
        }
      }

      if (platformConfig.quote) {
        const record = {
          $type: "app.bsky.embed.record" as const,
          record: platformConfig.quote,
        };
        embed = embed
          ? { $type: "app.bsky.embed.recordWithMedia", record, media: embed }
          : record;
      }

      const postPayload: Partial<AppBskyFeedPost.Record> & { text: string } = {
        text: rt.text,
        facets: rt.facets,
        ...(platformConfig.langs !== undefined
          ? { langs: platformConfig.langs }
          : {}),
        ...(platformConfig.tags !== undefined
          ? { tags: platformConfig.tags }
          : {}),
        ...(platformConfig.reply !== undefined
          ? { reply: platformConfig.reply }
          : {}),
        ...(platformConfig.self_labels !== undefined
          ? {
              labels: {
                $type: "com.atproto.label.defs#selfLabels" as const,
                values: platformConfig.self_labels.map((val) => ({ val })),
              },
            }
          : {}),
      };

      if (embed) {
        postPayload.embed = embed;
      }

      this.requests.push({ postRequest: postPayload });

      const response =
        platformConfig.reply_controls !== undefined ||
        platformConfig.allow_quotes !== undefined
          ? await this.#postWithGates(postPayload, platformConfig)
          : await this.#agent.post(postPayload);

      this.responses.push({ postResponse: response });
      return {
        post_id: postId,
        provider_connection_id: account.id,
        success: true,
        provider_post_id: response.uri,
        provider_post_url: `https://bsky.app/profile/${
          account.social_provider_user_name
        }/post/${response.uri.split("/").pop()}`,
        details: {
          trimmed: caption.length > trimmedCaption.length,
          requests: this.requests,
          responses: this.responses,
        },
      };
    } catch (error) {
      console.error(error.message);
      return {
        post_id: postId,
        provider_connection_id: account.id,
        success: false,
        error_message: error.message,
        details: {
          error: { name: error.name, message: error.message },
          requests: this.requests,
          responses: this.responses,
        },
      };
    }
  }

  async #uploadCaptions(
    captions: NonNullable<BlueskyConfiguration["video_captions"]>,
  ): Promise<AppBskyEmbedVideo.Caption[]> {
    const result = await tasks.triggerAndWait<typeof uploadBlueskyCaptions>(
      "upload-bluesky-captions",
      {
        captions,
        service: this.#agent.dispatchUrl.toString(),
        session: this.#agent.session!,
      },
    );
    if (!result.ok)
      throw new Error("Failed to upload Bluesky captions", {
        cause: result.error,
      });
    return jsonToLex(result.output) as AppBskyEmbedVideo.Caption[];
  }

  async #postWithGates(
    payload: Partial<AppBskyFeedPost.Record> & { text: string },
    config: BlueskyConfiguration,
  ): Promise<{ uri: string }> {
    const rkey = TID.nextStr();
    const repo = this.#agent.session!.did;
    const uri = `at://${repo}/app.bsky.feed.post/${rkey}`;
    const createdAt = new Date().toISOString();
    const writes: NonNullable<ComAtprotoRepoApplyWrites.InputSchema["writes"]> =
      [
        {
          $type: "com.atproto.repo.applyWrites#create",
          collection: "app.bsky.feed.post",
          rkey,
          value: { ...payload, $type: "app.bsky.feed.post", createdAt },
        },
      ];
    if (config.reply_controls !== undefined)
      writes.push({
        $type: "com.atproto.repo.applyWrites#create",
        collection: "app.bsky.feed.threadgate",
        rkey,
        value: {
          $type: "app.bsky.feed.threadgate",
          post: uri,
          createdAt,
          allow: config.reply_controls.allow.map((rule) => ({
            $type: `app.bsky.feed.threadgate#${rule.type}Rule`,
            ...(rule.type === "list" ? { list: rule.list } : {}),
          })),
        },
      });
    if (config.allow_quotes !== undefined)
      writes.push({
        $type: "com.atproto.repo.applyWrites#create",
        collection: "app.bsky.feed.postgate",
        rkey,
        value: {
          $type: "app.bsky.feed.postgate",
          post: uri,
          createdAt,
          embeddingRules: config.allow_quotes
            ? []
            : [{ $type: "app.bsky.feed.postgate#disableRule" }],
        },
      });
    this.requests.push({
      applyWritesRequest: { repo, writes, validate: true },
    });
    const response = await this.#agent.com.atproto.repo.applyWrites({
      repo,
      writes,
      validate: true,
    });
    this.responses.push({ applyWritesResponse: response.data });
    return { uri };
  }

  async #processVideo({ medium }: { medium: PostMedia }): Promise<{
    video: BlobRef;
    aspectRatio: {
      width: number;
      height: number;
    };
  }> {
    const { data: serviceAuth } =
      await this.#agent.com.atproto.server.getServiceAuth({
        aud: `did:web:${this.#agent.dispatchUrl.host}`,
        lxm: "com.atproto.repo.uploadBlob",
        exp: Date.now() / 1000 + 60 * 30, // 30 minutes
      });

    const token = serviceAuth.token;

    const result = await tasks.triggerAndWait<typeof uploadBlueskyVideo>(
      "upload-bluesky-video",
      {
        url: medium.url,
        mediumId: medium.id,
        stored: medium.stored,
        skipProcessing: shouldSkipProcessing(medium),
        token,
        did: this.#agent.session!.did,
        mediaProcessingBackend: medium.mediaProcessingBackend,
        postId: medium.postId,
      },
    );
    if (!result.ok) {
      const error = result.error as { message?: string };
      throw new Error(error?.message || "Failed to upload Bluesky video", {
        cause: result.error,
      });
    }
    this.requests.push(...result.output.requests);
    this.responses.push(...result.output.responses);
    if (!result.output.success)
      throw Object.assign(new Error(), result.output.error);
    const { width, height } = result.output;
    if (!width || !height)
      throw new Error("Bluesky video requires valid dimensions");
    const jobStatus = jsonToLex(
      result.output.jobStatus,
    ) as AppBskyVideoDefs.JobStatus;

    if (!jobStatus.jobId) {
      logger.error("Error starting video upload job", {
        error: jobStatus,
      });

      throw new Error(`Unable to start video upload, ${jobStatus.error}`);
    }

    let blob: BlobRef | undefined = jobStatus.blob;
    let lastJobStatus: AppBskyVideoDefs.JobStatus = jobStatus;
    const videoAgent = new AtpAgent({ service: "https://video.bsky.app" });

    for (
      let attempt = 1;
      !blob && attempt <= this.#videoStatusMaxAttempts;
      attempt++
    ) {
      console.log(
        `Checking Bluesky video status, attempt ${attempt}/${this.#videoStatusMaxAttempts}`,
      );

      this.requests.push({
        videoStatusRequest: {
          jobId: jobStatus.jobId,
          attempt,
        },
      });

      const { data: status } = await videoAgent.app.bsky.video.getJobStatus({
        jobId: jobStatus.jobId,
      });

      lastJobStatus = status.jobStatus;

      this.responses.push({
        videoStatusResponse: status.jobStatus,
        attempt,
      });

      console.log(
        "Bluesky video status:",
        status.jobStatus.state,
        status.jobStatus.progress || "",
        status.jobStatus.error || "",
        status.jobStatus.message || "",
      );

      if (status.jobStatus.blob) {
        blob = status.jobStatus.blob;
        break;
      }

      if (status.jobStatus.state?.trim() === "JOB_STATE_FAILED") {
        const errorMessage = this.#getJobStatusErrorMessage(status.jobStatus);

        logger.error("Bluesky video processing job failed", {
          jobId: jobStatus.jobId,
          error: status.jobStatus.error,
          message: status.jobStatus.message,
          jobStatus: status.jobStatus,
        });

        throw new Error(`Failed to process video: ${errorMessage}`);
      }

      if (status.jobStatus.state?.trim() === "JOB_STATE_COMPLETED") {
        break;
      }

      if (attempt < this.#videoStatusMaxAttempts) {
        const delay = this.#getRetryDelayMs(attempt);
        console.log(
          `Bluesky video not ready. Waiting ${delay / 1000} seconds before retrying...`,
        );
        await wait.for({ seconds: delay / 1000 });
      }
    }

    if (!blob) {
      const errorMessage = this.#getJobStatusErrorMessage(lastJobStatus);

      logger.error("Bluesky video processing max attempts reached", {
        jobId: jobStatus.jobId,
        error: lastJobStatus.error,
        message: lastJobStatus.message,
        jobStatus: lastJobStatus,
      });

      throw new Error(
        `Max attempts reached. Failed to process video: ${errorMessage}. Last status: ${JSON.stringify(lastJobStatus)}`,
      );
    }

    return {
      video: blob,
      aspectRatio: {
        width,
        height,
      },
    };
  }

  #getRetryDelayMs(attempt: number): number {
    return Math.min(
      this.#videoStatusInitialDelayMs *
        Math.pow(this.#videoStatusRetryBackoffMultiplier, attempt - 1),
      this.#maxRetryDelayMs,
    );
  }

  #getJobStatusErrorMessage(jobStatus: AppBskyVideoDefs.JobStatus): string {
    const details = [jobStatus.error, jobStatus.message].filter(Boolean);

    if (details.length > 0) {
      return details.join(": ");
    }

    return JSON.stringify(jobStatus);
  }

  async #processImages({
    caption,
    media,
  }: {
    caption: string;
    media: PostMedia[];
  }): Promise<
    {
      alt: string;
      image: BlobRef;
      aspectRatio: {
        width: number;
        height: number;
      };
    }[]
  > {
    const images = [];
    for (const medium of media) {
      const result = await triggerImageTransform({
        url: medium.url,
        mediumId: medium.id,
        stored: medium.stored,
        platform: "bluesky",
        skipProcessing: shouldSkipProcessing(medium),
        mediaProcessingBackend: medium.mediaProcessingBackend,
        postId: medium.postId,
      });
      if (!result.ok) {
        throw new Error("Failed to prepare Bluesky image", {
          cause: result.error,
        });
      }
      const { width, height, mimeType: encoding, url } = result.output;
      if (!width || !height)
        throw new Error("Bluesky images require valid dimensions");
      const uploadResult = await tasks.triggerAndWait<
        typeof uploadBlueskyImage
      >("upload-bluesky-image", {
        url,
        encoding,
        service: this.#agent.dispatchUrl.toString(),
        session: this.#agent.session!,
      });
      if (!uploadResult.ok) {
        const childError = uploadResult.error;
        const message =
          childError &&
          typeof childError === "object" &&
          "message" in childError &&
          typeof childError.message === "string" &&
          childError.message
            ? childError.message
            : "Failed to upload Bluesky image";
        throw Object.assign(new Error(), {
          name: "Error",
          message,
          cause: childError,
        });
      }

      images.push({
        alt: medium.alt_text || caption || "Image",
        image: jsonToLex(uploadResult.output) as BlobRef,
        aspectRatio: {
          width,
          height,
        },
      });
    }

    return images;
  }

  async #fetchEmbedCard(
    url: string,
  ): Promise<$Typed<AppBskyEmbedExternal.Main> | undefined> {
    try {
      const result = await tasks.triggerAndWait<
        typeof uploadBlueskyLinkPreview
      >("upload-bluesky-link-preview", {
        url,
        service: this.#agent.dispatchUrl.toString(),
        session: this.#agent.session!,
      });
      if (!result.ok)
        throw new Error("Failed to create Bluesky embed card", {
          cause: result.error,
        });
      if (!result.output) return undefined;
      const card = jsonToLex(result.output) as NonNullable<
        typeof result.output
      >;
      return {
        $type: "app.bsky.embed.external",
        external: {
          ...card.external,
          title: card.external.title ?? "",
          description: card.external.description ?? "",
        },
      };
    } catch (error) {
      console.error("Error creating embed card:", error);
      return undefined;
    }
  }
}
