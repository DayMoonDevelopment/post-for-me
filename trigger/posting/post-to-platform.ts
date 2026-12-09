import { createClient } from "@supabase/supabase-js";
import { idempotencyKeys, logger, task, tasks } from "@trigger.dev/sdk";
import { addTagsBestEffort } from "../lib/best-effort-tags";
import { PostClient } from "./post-client";
import { TwitterPostClient } from "./platforms/twitter-post-client";
import { InstagramPostClient } from "./platforms/instagram-post-client";
import { FacebookPostClient } from "./platforms/facebook-post-client";
import { LinkedInPostClient } from "./platforms/linkedin-post-client";
import { TikTokPostClient } from "./platforms/tiktok-post-client";
import { BlueskyPostClient } from "./platforms/bluesky-post-client";
import { ThreadsPostClient } from "./platforms/threads-post-client";
import { PinterestPostClient } from "./platforms/pinterest-post-client";
import { YouTubePostClient } from "./platforms/youtube-post-client";
import { TikTokBusinessPostClient } from "./platforms/tiktok_business-post-client";

import {
  IndividualPostData,
  PlatformAppCredentials,
  PostResult,
  SocialAccount,
} from "./post.types";
import { shouldRefreshToken } from "./token-refresh";
import Stripe from "stripe";
import { Database } from "../supabase.types";
import { extractPlatformError } from "./platform-error";
import { resolveMediaProcessingBackend } from "../media/media-processing-backend";
import {
  linkCreditPostResultBestEffort,
  reserveTeamCredit,
  transitionCreditBestEffort,
} from "../usage/credit-allocations";
import { syncTeamSocialCreditUsagePeriod } from "../usage/team-social-credit-usage-period";
import type { CreditHold } from "../usage/credit-allocations";
import { XQuotaError } from "../usage/x-quota-error";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
const STRIPE_METER_EVENT = process.env.STRIPE_METER_EVENT || "successful_post";

const supabaseClient = createClient<Database>(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
);

const createPostClient = ({
  platformName,
  appCredentials,
  useSupabaseMedia = false,
}: {
  platformName: string;
  appCredentials: PlatformAppCredentials;
  useSupabaseMedia?: boolean;
}): PostClient => {
  switch (platformName) {
    case "x":
      return new TwitterPostClient(appCredentials);
    case "instagram":
      return new InstagramPostClient(appCredentials);
    case "facebook":
      return new FacebookPostClient(appCredentials);
    case "linkedin":
      return new LinkedInPostClient(appCredentials);
    case "tiktok":
      return new TikTokPostClient(appCredentials, useSupabaseMedia);
    case "bluesky":
      return new BlueskyPostClient(appCredentials);
    case "threads":
      return new ThreadsPostClient(appCredentials);
    case "pinterest":
      return new PinterestPostClient(appCredentials);
    case "youtube":
      return new YouTubePostClient(appCredentials);
    case "tiktok_business":
      return new TikTokBusinessPostClient(appCredentials);
    default:
      throw Error("Invalid Platform");
  }
};

export const handleTokenRefresh = async ({
  postClient,
  account,
}: {
  postClient: PostClient;
  account: SocialAccount;
}): Promise<{ success: boolean; error?: string; details?: unknown }> => {
  const result = await attemptTokenRefresh({ postClient, account });
  if (result.success) return result;

  logger.warn("Token refresh failed; reloading account before posting", {
    accountId: account.id,
    provider: account.provider,
    error: result.error,
  });

  try {
    const { data, error } = await supabaseClient
      .from("social_provider_connections")
      .select("*")
      .eq("id", account.id)
      .single();

    if (error || !data || !data.access_token) {
      logger.error("Unable to reload account after token refresh failure", {
        accountId: account.id,
        error: error?.message || "Account missing or has no access token",
      });
      return result;
    }

    Object.assign(account, {
      provider: data.provider,
      social_provider_user_name: data.social_provider_user_name,
      social_provider_user_id: data.social_provider_user_id,
      social_provider_metadata: data.social_provider_metadata,
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      access_token_expires_at: data.access_token_expires_at
        ? new Date(data.access_token_expires_at)
        : null,
      refresh_token_expires_at: data.refresh_token_expires_at
        ? new Date(data.refresh_token_expires_at)
        : null,
    });
    return { success: true };
  } catch (error) {
    logger.error("Unable to reload account after token refresh failure", {
      accountId: account.id,
      error: error instanceof Error ? error.message : "Account reload failed",
    });
    return result;
  }
};

const attemptTokenRefresh = async ({
  postClient,
  account,
}: {
  postClient: PostClient;
  account: SocialAccount;
}): Promise<{ success: boolean; error?: string; details?: unknown }> => {
  try {
    const { access_token, expires_at, refresh_token } =
      await postClient.refreshAccessToken(account);

    if (!access_token) {
      console.error(
        `Failed to refresh ${account.provider} token for account ${account.id}`,
      );

      return {
        success: false,
        error: `Failed to refresh ${account.provider} token for account ${account.id}`,
      };
    }

    const updateData: {
      access_token?: string;
      access_token_expires_at?: string;
      refresh_token?: string;
    } = {
      access_token,
      access_token_expires_at: expires_at,
    };

    account.access_token = access_token;
    account.access_token_expires_at = new Date(expires_at);

    if (refresh_token) {
      updateData.refresh_token = refresh_token;
      account.refresh_token = refresh_token;
    }

    const { error } = await supabaseClient
      .from("social_provider_connections")
      .update(updateData)
      .eq("id", account.id);

    if (error) {
      console.error(error);

      return {
        success: false,
        error: error.message,
      };
    }
  } catch (refreshError) {
    const platformError = extractPlatformError(refreshError);
    console.error(platformError.message);
    return {
      success: false,
      error: platformError.message,
      details: platformError.data,
    };
  }

  return {
    success: true,
  };
};

export const postToPlatform = task({
  id: "post-to-platform",
  maxDuration: 3600,
  retry: {
    maxAttempts: 2,
    outOfMemory: {
      machine: "large-1x",
    },
  },
  machine: "small-2x",
  run: async (payload: IndividualPostData): Promise<PostResult> => {
    const {
      platform,
      media: inputMedia,
      caption,
      account,
      platformConfig,
      postId,
      stripeCustomerId,
      teamId,
      appCredentials,
      isSystemProject,
      projectId,
    } = payload;
    const media = inputMedia.map((medium) => ({ ...medium, postId }));
    const scope = {
      teamId,
      postId,
      accountId: account.id,
      quickstartX: platform === "x" && isSystemProject,
      slot:
        platformConfig &&
        "placement" in platformConfig &&
        platformConfig.placement === "stories" &&
        media[0]
          ? `story:${media[0].id}`
          : "post",
    };
    let hold: CreditHold | null = null;
    let disposition: "consumed" | "released" | undefined;
    let postResult: PostResult | null = null;
    try {
      await addTagsBestEffort(`${account.id}`);

      logger.info("Starting post processing", {
        postId,
        platform,
        accountId: account.id,
      });

      logger.info("Creating Post Client");
      const postClient = createPostClient({
        platformName: platform,
        appCredentials,
        useSupabaseMedia: platform === "tiktok" && isSystemProject === false,
      });

      // Each PostClient declares which media types it can publish (e.g.
      // Facebook/Twitter clients only special-case "video" and would
      // otherwise silently submit a PDF as an image). Unsupported media is
      // dropped and the post proceeds with whatever remains; the account
      // post only fails outright if every attached medium is unsupported.
      const unsupportedMedia = media.filter(
        (m) => !postClient.supportedMediaTypes.includes(m.type),
      );
      const supportedMedia = media
        .filter((m) => postClient.supportedMediaTypes.includes(m.type))
        .map((medium) => ({
          ...medium,
          mediaProcessingBackend: resolveMediaProcessingBackend(
            postId,
            medium.mediaProcessingBackend,
          ),
        }));

      if (unsupportedMedia.length > 0) {
        const unsupportedTypes = [
          ...new Set(unsupportedMedia.map((m) => m.type)),
        ].join(", ");

        if (supportedMedia.length === 0) {
          const error_message = `${unsupportedTypes} media is not supported on ${platform} and was not published to this account`;
          logger.error(error_message, { platform, account: account.id });
          postResult = {
            provider_connection_id: account.id,
            post_id: postId,
            success: false,
            error_message,
          };
          throw new Error(error_message);
        }

        logger.warn(
          `Dropping unsupported media (${unsupportedTypes}) for ${platform}; continuing with remaining media`,
          {
            platform,
            account: account.id,
            droppedMediaIds: unsupportedMedia.map((m) => m.id),
          },
        );
      }

      if (shouldRefreshToken(account)) {
        logger.info("Refreshing Token", {
          platform: account.provider,
          accountId: account.id,
        });
        const refreshed = await handleTokenRefresh({
          postClient,
          account: account as SocialAccount,
        });

        if (!refreshed.success) {
          logger.error("Failed to refresh token", {
            accountId: account.id,
            error: refreshed.error,
          });
          postResult = {
            provider_connection_id: account.id,
            post_id: postId,
            success: false,
            error_message: refreshed.error,
            details: refreshed.details,
          };

          throw new Error("Invalid Token");
        }
      }

      const twitter =
        postClient instanceof TwitterPostClient ? postClient : null;
      const preparedContent = twitter?.prepareContent(caption, account);
      const admission = await reserveTeamCredit(
        supabaseClient,
        scope,
        preparedContent?.hasLink,
        supportedMedia.some((m) => m.type === "video")
          ? "video"
          : supportedMedia.some((m) => m.type === "image")
            ? "image"
            : "text",
        stripeCustomerId
          ? async () => {
              await syncTeamSocialCreditUsagePeriod(
                supabaseClient,
                stripe,
                teamId,
                stripeCustomerId,
              );
            }
          : undefined,
      );
      const publication = {
        postId,
        account,
        caption,
        media: supportedMedia,
        platformConfig,
      };
      if (admission && "replay" in admission) {
        postResult = {
          ...admission.replay,
          details: { ...admission.replay.details, x_quota_replay: true },
        };
      } else {
        hold = admission;
        postResult = twitter
          ? await twitter.post({ ...publication, preparedContent })
          : await postClient.post(publication);
        const quota = postResult.details?.x_quota as
          | { code?: string }
          | undefined;
        // An uncertain provider submission keeps its reservation for reconciliation.
        disposition = postResult.success
          ? "consumed"
          : quota?.code === "publication_pending_reconciliation"
            ? undefined
            : "released";
      }

      if (postResult.success && !postResult.details?.x_quota_replay) {
        try {
          logger.info("Increasing stripe meter", {
            meter: STRIPE_METER_EVENT,
            stripe_customer_id: stripeCustomerId,
          });
          const meterEvent = await stripe.billing.meterEvents.create({
            event_name: STRIPE_METER_EVENT,
            payload: {
              stripe_customer_id: stripeCustomerId,
            },
          });

          logger.info("Created meter event", { meterEvent });
        } catch (error) {
          logger.error("Failed to increase stripe meter", {
            meter: STRIPE_METER_EVENT,
            stripe_customer_id: stripeCustomerId,
            error,
          });
        }
      }
    } catch (error) {
      logger.error("Failed Processing Platform Post", {
        error: extractPlatformError(error).message,
      });

      if (error instanceof XQuotaError) {
        postResult = {
          provider_connection_id: account.id,
          success: false,
          error_message: error.message,
          post_id: postId,
          details: { x_quota: error.details },
        };
      } else if (!postResult) {
        postResult = {
          provider_connection_id: account.id,
          success: false,
          error_message:
            "Unexcpted Error: Post Status Unavailable, Please check the social account.",
          post_id: postId,
          details: { error: extractPlatformError(error).message },
        };
      }
    }

    await addTagsBestEffort(
      `result_${postResult.success ? "success" : "error"}`,
    );

    logger.info("Saving Post Result", { postResult });
    if (postResult.success && postResult.details?.x_quota_replay) {
      const { data: existing, error } = await supabaseClient
        .from("social_post_results")
        .select("id")
        .eq("post_id", postId)
        .eq("provider_connection_id", account.id)
        .eq("provider_post_id", postResult.provider_post_id!)
        .eq("success", true)
        .limit(1);
      if (error) throw error;
      if (existing?.length) {
        await linkCreditPostResultBestEffort(supabaseClient, existing[0].id);
        return postResult;
      }
    }
    const { data: insertedPostResult, error: insertResultError } =
      await supabaseClient
        .from("social_post_results")
        .insert(postResult)
        .select()
        .single();

    if (insertResultError) {
      logger.error("Failed to insert post result", { insertResultError });
      if (disposition)
        await transitionCreditBestEffort(hold, disposition, postResult);
    } else {
      if (disposition)
        await transitionCreditBestEffort(
          hold,
          disposition,
          postResult,
          insertedPostResult.id,
        );
      if (insertedPostResult.success) {
        if (!hold && insertedPostResult.provider_post_id)
          await linkCreditPostResultBestEffort(
            supabaseClient,
            insertedPostResult.id,
          );
        await idempotencyKeys
          .create(["increment-team-usage", insertedPostResult.id], {
            scope: "global",
          })
          .then((idempotencyKey) =>
            tasks.trigger(
              "increment-team-usage",
              {
                team_id: teamId,
                stripe_customer_id: stripeCustomerId,
              },
              {
                idempotencyKey,
                idempotencyKeyTTL: "1h",
              },
            ),
          )
          .catch((error) => {
            logger.error("Failed to trigger increment team usage", {
              team_id: teamId,
              social_post_result_id: insertedPostResult.id,
              error,
            });
          });
      }

      await tasks.trigger("process-webhooks", {
        projectId: projectId,
        eventType: "social.post.result.created",
        eventData: {
          details: insertedPostResult.details,
          id: insertedPostResult.id,
          error: insertedPostResult.error_message,
          platform_data: {
            id: insertedPostResult.provider_post_id,
            url: insertedPostResult.provider_post_url,
          },
          post_id: insertedPostResult.post_id,
          social_account_id: insertedPostResult.provider_connection_id,
          success: insertedPostResult.success,
        },
      });

      const { error: postResultMediaError } = await supabaseClient
        .from("social_post_result_post_media")
        .insert(
          media.map((m) => ({
            social_post_result_id: insertedPostResult.id,
            social_post_media_id: m.id,
          })),
        );

      if (postResultMediaError) {
        logger.error("Failed to insert post result media", {
          postResultMediaError,
        });
      }
    }

    logger.info("Posting complete", { ...postResult });
    return postResult;
  },
});
