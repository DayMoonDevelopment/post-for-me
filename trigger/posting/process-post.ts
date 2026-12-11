import { logger, task, tasks, wait } from "@trigger.dev/sdk";
import { addTagsBestEffort } from "../lib/best-effort-tags";
import { resolvePlatformConfiguration } from "./resolve-platform-configuration";
import { createClient } from "@supabase/supabase-js";
import type {
  IndividualPostData,
  PlatformAppCredentials,
  PlatformConfiguration,
  Post,
  PostProjectContext,
  PostResult,
  UserTag,
} from "./post.types";
import { Unkey } from "@unkey/api";
import type { StoredMedia } from "../media/media-recipes";
import { selectPostMedia } from "./media-selection";
import { resolveMediaProcessingBackend, type MediaProcessingRouting } from "../media/media-processing-backend";
import { enqueueMediaServerPostCleanup } from "../media/media-server";

import { Database, Json } from "../supabase.types";

const supabaseClient = createClient<Database>(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
);

const transformPostData = (data: {
  caption: string;
  created_at: string;
  external_id: string | null;
  id: string;
  post_at: string;
  project_id: string;
  status: Database["public"]["Enums"]["social_post_status"];
  updated_at: string;
  social_post_provider_connections: {
    social_provider_connections: {
      provider: string;
      id: string;
      social_provider_user_name: string | null | undefined;
      social_provider_user_id: string;
      access_token: string | null | undefined;
      refresh_token: string | null | undefined;
      access_token_expires_at: string | null | undefined;
      refresh_token_expires_at: string | null | undefined;
      external_id: string | null | undefined;
    };
  }[];
  social_post_media: {
    url: string;
    thumbnail_url: string | null;
    thumbnail_timestamp_ms: number | null;
    provider: string | null;
    provider_connection_id: string | null;
    alt_text?: string | null;
    tags?: Json;
    index: number;
  }[];
  social_post_configurations: {
    caption: string | null;
    provider: string | null;
    provider_connection_id: string | null;
    provider_data: any;
  }[];
}) => {
  const postMedia = data.social_post_media
    .filter((media) => !media.provider && !media.provider_connection_id)
    .map((media) => ({
      url: media.url,
      thumbnail_url: media.thumbnail_url,
      thumbnail_timestamp_ms: media.thumbnail_timestamp_ms,
      alt_text: media.alt_text,
      tags: media.tags as any[],
      index: media.index,
    }));

  const accountConfigurations = data.social_post_configurations
    .filter((config) => config.provider_connection_id)
    .map((config) => {
      const configData: PlatformConfiguration =
        config.provider_data as PlatformConfiguration;

      return {
        social_account_id: config.provider_connection_id!, //Social account id is always defined
        configuration: {
          caption: config.caption,
          media: data.social_post_media
            .filter(
              (media) =>
                media.provider_connection_id === config.provider_connection_id,
            )
            .map((media) => ({
              url: media.url,
              thumbnail_url: media.thumbnail_url,
              thumbnail_timestamp_ms: media.thumbnail_timestamp_ms,
              alt_text: media.alt_text,
              tags: media.tags as any[],
              index: media.index,
            })),
          ...configData,
        },
      };
    });

  const platformConfigurations: any = {};

  data.social_post_configurations
    .filter((config) => config.provider)
    .map((config) => {
      platformConfigurations[config.provider!] = {
        caption: config.caption,
        media: data.social_post_media
          .filter((media) => media.provider === config.provider)
          .map((media) => ({
            url: media.url,
            thumbnail_url: media.thumbnail_url,
            thumbnail_timestamp_ms: media.thumbnail_timestamp_ms,
            alt_text: media.alt_text,
            tags: media.tags as any[],
            index: media.index,
          })),
        ...(config.provider_data as PlatformConfiguration),
      };
    });

  const socialAccounts = data.social_post_provider_connections.map(
    (connection) => ({
      id: connection.social_provider_connections.id,
      platform: connection.social_provider_connections.provider!,
      username:
        connection.social_provider_connections.social_provider_user_name,
      user_id: connection.social_provider_connections.social_provider_user_id,
      access_token: connection.social_provider_connections.access_token || "",
      refresh_token: connection.social_provider_connections.refresh_token,
      access_token_expires_at:
        connection.social_provider_connections.access_token_expires_at ||
        new Date().toISOString(),
      refresh_token_expires_at:
        connection.social_provider_connections.refresh_token_expires_at,
      external_id: connection.social_provider_connections.external_id,
    }),
  );

  return {
    id: data.id,
    external_id: data.external_id,
    caption: data.caption,
    status: data.status,
    media: postMedia,
    platform_configurations: platformConfigurations,
    account_configurations: accountConfigurations,
    social_accounts: socialAccounts,
    scheduled_at: data.post_at,
    created_at: data.created_at,
    updated_at: data.updated_at,
  };
};

const unkey = new Unkey({ rootKey: process.env.UNKEY_ROOT_KEY! });

const UNKEY_MAX_RETRIES = 3;

export type ProcessedMedium = MediaProcessingRouting & {
  stored?: StoredMedia;
  thumbnail_stored?: StoredMedia;
  id: string;
  provider?: string | null;
  provider_connection_id?: string | null;
  url: string;
  thumbnail_url: string;
  thumbnail_timestamp_ms?: number | null;
  type: string;
  alt_text?: string | null;
  tags?: UserTag[] | null;
  skip_processing?: boolean | null;
  position: number;
};

// Videos are routed through ffmpeg processing separately from images, but
// that split must never determine final publish order — the caller
// re-sorts by `position` via `orderProcessedMedia` once processing
// completes. See PFM-1141/1129/1131: concatenating images-then-videos
// silently discarded the original interleaving of mixed-media posts.
// `position` is seeded from the persisted `social_post_media.index` column
// (not array read order) so ordering is stable even for an all-image or
// all-video carousel, where the split above is a no-op.
export function splitLocalizedMediaForProcessing(
  succesfulMedia: ProcessedMedium[],
): { readyMedia: ProcessedMedium[]; videosToProcess: ProcessedMedium[] } {
  const postImages = succesfulMedia.filter((medium) => medium.type !== "video");
  const postVideos = succesfulMedia.filter((medium) => medium.type === "video");

  return {
    readyMedia: [...postImages, ...postVideos.filter((m) => m.skip_processing)],
    videosToProcess: postVideos.filter((m) => !m.skip_processing),
  };
}

export function orderProcessedMedia(
  readyMedia: ProcessedMedium[],
  processedVideos: ProcessedMedium[],
): ProcessedMedium[] {
  return [...readyMedia, ...processedVideos].sort(
    (a, b) => a.position - b.position,
  );
}

export type ProcessPostPayload = {
  index: number;
  post: Post;
  project?: PostProjectContext;
} & MediaProcessingRouting;

export const processPost = task({
  id: "process-post",
  maxDuration: 3600,
  retry: { maxAttempts: 1 },
  run: async (payload: ProcessPostPayload) => {
    const { post } = payload;
    const mediaProcessingBackend = resolveMediaProcessingBackend(post.id, payload.mediaProcessingBackend);
    logger.info("Selected media processing backend", { postId: post.id, mediaProcessingBackend });
    logger.info("Starting post processing", { postId: post.id });

    await addTagsBestEffort([
      `${post.id}`,
      `${post.project_id}`,
      `media-processing-backend:${mediaProcessingBackend}`,
    ]);

    logger.info("Getting post accounts");
    const accounts = post.social_post_provider_connections?.map(
      ({ social_provider_connections: connection }) => ({
        ...connection,
      }),
    );

    const errorResults: PostResult[] = [];

    try {
      if (!accounts || accounts.length === 0) {
        logger.error("No accounts found for post", { postId: post.id });
        return [];
      }

      logger.info("Checking API Key is valid");
      let apiKeyEnabled = false;

      for (let retryCount = 0; retryCount <= UNKEY_MAX_RETRIES; retryCount++) {
        try {
          const { data } = await unkey.keys.getKey({ keyId: post.api_key });

          apiKeyEnabled = data.enabled;
          logger.info("Found API Key", { data });
          break;
        } catch (error) {
          apiKeyEnabled = false;
          const hasRetriesLeft = retryCount < UNKEY_MAX_RETRIES;
          const delaySeconds = 2 ** retryCount;

          logger.warn("Unkey API key validation failed, retrying", {
            retryAttempt: retryCount + 1,
            maxRetries: UNKEY_MAX_RETRIES,
            delaySeconds,
            error,
          });

          if (hasRetriesLeft) {
            await wait.for({ seconds: delaySeconds });
          }
        }
      }

      if (!apiKeyEnabled) {
        logger.error("API Key is invalid");
        errorResults.push(
          ...accounts.map((connection) => ({
            success: false,
            provider_connection_id: connection.id,
            post_id: post.id,
            error_message: `API Key is invalid`,
          })),
        );
        throw new Error("API Key is invalid");
      }

      let project = payload.project;
      if (!project) {
        // Older API deployments and queued runs do not include billing context.
        const { data, error } = await supabaseClient
          .from("projects")
          .select("team_id,is_system,teams!inner(stripe_customer_id)")
          .eq("id", post.project_id)
          .single();
        if (error) logger.error("Could not load project billing context", { error });
        if (data) project = {
          projectId: post.project_id,
          teamId: data.team_id,
          isSystemProject: data.is_system,
          stripeCustomerId: data.teams.stripe_customer_id,
        };
      }
      if (!project?.stripeCustomerId || project.projectId !== post.project_id) {
        logger.error("Post dispatch is missing valid project billing context");
        errorResults.push(
          ...accounts.map((connection) => ({
            success: false,
            provider_connection_id: connection.id,
            post_id: post.id,
            error_message: `No project found`,
          })),
        );
        throw new Error("No project found");
      }

      await addTagsBestEffort(project.teamId);
      // App secrets stay in the worker, not in the queued dispatch payload.
      const { data: credentials, error: credentialsError } = accounts.some(
        ({ provider }) => provider !== "bluesky",
      )
        ? await supabaseClient
            .from("social_provider_app_credentials")
            .select("provider,app_id,app_secret")
            .eq("project_id", project.projectId)
        : { data: [], error: null };
      if (credentialsError) throw credentialsError;
      const projectCredentials: Pick<
        Database["public"]["Tables"]["social_provider_app_credentials"]["Row"],
        "provider" | "app_id" | "app_secret"
      >[] = credentials ?? [];
      const postMedia: ProcessedMedium[] = [];
      if (post.social_post_media && post.social_post_media.length > 0) {
        logger.info("Localizing Media", { media: post.social_post_media });

        const localizedMedia = await tasks.batchTriggerAndWait(
          mediaProcessingBackend === "trigger" ? "process-post-medium" : "process-live-medium",
          post.social_post_media.map((medium) => ({
            payload: {
              medium: {
                mediaProcessingBackend,
                postId: post.id,
                id: medium.id,
                provider: medium.provider,
                provider_connection_id: medium.provider_connection_id,
                url: medium.url,
                thumbnail_url: medium.thumbnail_url,
                thumbnail_timestamp_ms: medium.thumbnail_timestamp_ms,
                alt_text: medium.alt_text,
                tags: medium.tags,
                skip_processing: medium.skip_processing,
                position: medium.index,
              },
            },
          })),
        );

        logger.info("Localizing Media Complete", { localizedMedia });

        // Do not silently remove failed items or fall back to a lower-precedence override.
        // Preserve failed IDs so only accounts selecting them are stopped below.
        localizedMedia.runs.forEach((run, index) => {
          const original = post.social_post_media[index];
          if (run.ok) postMedia.push({ ...run.output, mediaProcessingBackend, postId: post.id });
          else postMedia.push({ ...original, position: original.index, type: "failed", thumbnail_url: original.thumbnail_url || "" });
        });

        // Zenith normalizes inside process-live-medium. For Trigger, dispatch
        // dependent video work here as one batch instead of one child per file.
        if (mediaProcessingBackend === "trigger") {
          const videos = postMedia.filter((medium) => medium.type === "video" && !medium.skip_processing);
          if (videos.length > 0) {
            const normalizedMedia = await tasks.batchTriggerAndWait(
              "ffmpeg-process-video",
              videos.map((medium) => ({ payload: { medium } })),
            );
            normalizedMedia.runs.forEach((run, index) => {
              const medium = videos[index];
              const position = postMedia.indexOf(medium);
              postMedia[position] = run.ok
                ? { ...medium, ...run.output, mediaProcessingBackend }
                : { ...medium, type: "failed" };
            });
          }
        }
        postMedia.sort((a, b) => a.position - b.position);

        if (postMedia.length == 0) {
          logger.error("All Media Failed");
          errorResults.push(
            ...accounts.map((connection) => ({
              success: false,
              provider_connection_id: connection.id,
              post_id: post.id,
              error_message: `All media failed to process, please check media URLS`,
            })),
          );
          throw new Error("All media failed to process");
        }
      }

      logger.info("Constructing Post Data");

      const postData = {
        id: post.id,
        stripe_customer_id: project.stripeCustomerId,
        caption: post.caption,
        configurations: post.social_post_configurations,
        media: postMedia,
        api_key: post.api_key,
        accounts: accounts,
      };

      logger.info("Constructed Post Data", { postId: post.id });

      const bulkPostData: IndividualPostData[] = [];
      const storyBulkPostData: IndividualPostData[] = [];
      for (const account of postData.accounts) {
        try {
          logger.info("Getting App Credentials");

          let appCredentials: PlatformAppCredentials | null = null;
          switch (account.provider) {
            case "bluesky":
              appCredentials = {
                app_id: "blue_sky_app_id",
                app_secret: "blue_sky_app_secret",
              } as PlatformAppCredentials;
              break;
            case "instagram":
              switch (account.social_provider_metadata?.connection_type) {
                case "instagram":
                  appCredentials = projectCredentials.find(
                    (credential) => credential.provider === "instagram",
                  ) as PlatformAppCredentials;
                  break;
                case "facebook":
                  appCredentials = projectCredentials.find(
                    (credential) =>
                      credential.provider === "instagram_w_facebook",
                  ) as PlatformAppCredentials;
                  break;
                default:
                  appCredentials = projectCredentials.find(
                    (credential) =>
                      credential.provider === account.provider ||
                      credential.provider === "instagram_w_facebook",
                  ) as PlatformAppCredentials;
                  break;
              }

              break;
            case "x":
              appCredentials = projectCredentials.find(
                (credential) =>
                  credential.provider ===
                  (account.social_provider_metadata?.connection_type ===
                  "oauth2"
                    ? "x_oauth2"
                    : "x"),
              ) as PlatformAppCredentials;
              break;
            default:
              appCredentials = projectCredentials.find(
                (credential) => credential.provider === account.provider,
              ) as PlatformAppCredentials;
              break;
          }

          if (!appCredentials) {
            logger.error("No App credentials found for provider", {
              provider: account.provider,
            });
            errorResults.push({
              success: false,
              provider_connection_id: account.id,
              post_id: post.id,
              error_message: `No App credentials found for provider ${account.provider}`,
            });
            continue;
          }

          logger.info("Got App Credentials");

          logger.info("Creating Individual Post Configuration");
          const platformConfig = postData.configurations.filter(
            (config) => config.provider == account.provider,
          )?.[0];
          const accountConfig = postData.configurations.filter(
            (config) => config.provider_connection_id == account.id,
          )?.[0];
          const platformMedia = postData.media.filter(
            (medium) => medium.provider == account.provider,
          );
          const accountMedia = postData.media.filter(
            (medium) => medium.provider_connection_id == account.id,
          );
          const defaultMedia = postData.media.filter(
            (medium) => !medium.provider && !medium.provider_connection_id,
          );

          logger.info("Procesing Configuration Data", {
            platformConfig,
            accountConfig,
            platformMedia,
            accountMedia,
            defaultMedia,
          });

          const caption =
            accountConfig?.caption ||
            platformConfig?.caption ||
            postData.caption;
          const media = selectPostMedia(postData.media, account, !!platformConfig);
          if (media.some((medium) => medium.type === "failed")) {
            throw new Error("Media failed to process, please check media URLs");
          }

          const platformData = resolvePlatformConfiguration(
            platformConfig?.provider_data,
            accountConfig?.provider_data,
          );

          const isStoryPlacement =
            (platformData as { placement?: string }).placement === "stories";

          if (isStoryPlacement) {
            for (const medium of media) {
              storyBulkPostData.push({
                stripeCustomerId: postData.stripe_customer_id,
                teamId: project.teamId,
                platform: account.provider,
                postId: postData.id,
                account,
                media: [medium],
                caption,
                platformConfig: platformData,
                appCredentials,
                isSystemProject: project.isSystemProject,
                projectId: project.projectId,
              });
            }
          } else {
            bulkPostData.push({
              stripeCustomerId: postData.stripe_customer_id,
              teamId: project.teamId,
              platform: account.provider,
              postId: postData.id,
              account,
              media,
              caption,
              platformConfig: platformData,
              appCredentials,
              isSystemProject: project.isSystemProject,
              projectId: project.projectId,
            });
          }

          logger.info("Created Indidividual Post Configuration");
        } catch (error: any) {
          logger.error("Failed Posting To Account", {
            accountId: account.id,
            postId: post.id,
            error: error?.message,
          });

          errorResults.push({
            success: false,
            error_message: error?.message || "Unkown error",
            provider_connection_id: account.id,
            post_id: postData.id,
            details: { error: error?.message },
          });
        }
      }

      if (bulkPostData.length > 0) {
        logger.info("Posting To Accounts", { count: bulkPostData.length });
        const batchPostResult = await tasks.batchTriggerAndWait(
          "post-to-platform",
          bulkPostData.map((data) => ({ payload: data })),
        );

        logger.info("Posting To Accounts Complete", { batchPostResult });
      }

      if (storyBulkPostData.length > 0) {
        logger.info("Posting Story Media Sequentially", {
          totalStoryPosts: storyBulkPostData.length,
        });

        for (const [index, storyPostData] of storyBulkPostData.entries()) {
          logger.info("Posting Story Media", {
            current: index + 1,
            total: storyBulkPostData.length,
            provider: storyPostData.platform,
            provider_connection_id: storyPostData.account.id,
          });

          const storyPostResult = await tasks.triggerAndWait(
            "post-to-platform",
            storyPostData,
          );

          logger.info("Posting Story Media Complete", {
            current: index + 1,
            total: storyBulkPostData.length,
            provider: storyPostData.platform,
            provider_connection_id: storyPostData.account.id,
            success: storyPostResult.ok,
          });
        }
      }
    } catch (error) {
      logger.error("Unexpected Error", { error });
    } finally {
      if (errorResults && errorResults.length > 0) {
        logger.info("Saving Post Results", { errorResults });
        const { data: insertedPostResults, error: insertResultsError } =
          await supabaseClient
            .from("social_post_results")
            .insert(errorResults)
            .select();

        if (insertResultsError) {
          logger.error("Failed to insert post results", { insertResultsError });
        } else {
          const webhookEvents = insertedPostResults.map((r) => ({
            payload: {
              projectId: post.project_id,
              eventType: "social.post.result.created",
              eventData: {
                details: r.details,
                id: r.id,
                error: r.error_message,
                platform_data: {
                  id: r.provider_post_id,
                  url: r.provider_post_url,
                },
                post_id: r.post_id,
                social_account_id: r.provider_connection_id,
                success: r.success,
              },
            },
          }));
          await tasks.batchTrigger("process-webhooks", webhookEvents);
        }
      }

      logger.info("Updating Post Status");
      const { data: updatedPost, error: updatePostError } = await supabaseClient
        .from("social_posts")
        .update({
          status: "processed",
        })
        .eq("id", post.id)
        .select(
          `
        *,
        social_post_provider_connections (
          social_provider_connections (
            *
          )
        ),
        social_post_media (
          url,
          thumbnail_url,
          thumbnail_timestamp_ms,
          provider,
          provider_connection_id,
          alt_text,
          tags,
          index
        ),
        social_post_configurations (
         caption,
         provider,
         provider_connection_id,
         provider_data
        )
        `,
        )
        .order("index", { referencedTable: "social_post_media" })
        .single();

      if (updatePostError) {
        logger.error("Failed to update post status", { updatePostError });
      }

      if (!updatePostError && updatedPost && mediaProcessingBackend === "zenith") {
        try {
          const redisUrl = process.env.MEDIA_SERVER_REDIS_URL;
          if (redisUrl) {
            await enqueueMediaServerPostCleanup(redisUrl, post.id);
            logger.info("Queued post media cleanup", { postId: post.id });
          } else {
            logger.warn("Failed to queue post media cleanup", { postId: post.id });
          }
        } catch {
          // Transport errors can contain credentials; do not log them verbatim.
          logger.warn("Failed to queue post media cleanup", { postId: post.id });
        }
      }

      if (updatedPost) {
        await tasks.trigger("process-webhooks", {
          projectId: post.project_id,
          eventType: "social.post.updated",
          eventData: transformPostData(updatedPost),
        });
      }
    }
  },
});
