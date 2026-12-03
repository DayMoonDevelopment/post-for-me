import { createClient } from "@supabase/supabase-js";
import { logger, task } from "@trigger.dev/sdk";

import { captureServerEvent, deterministicUuid } from "../lib/posthog";
import { Database, Json } from "../supabase.types";

type TeamNotification =
  Database["public"]["Tables"]["team_notifications"]["Row"];

type LoopsMetadata = {
  transactional_id?: string;
  data?: Record<string, Json>;
};

type TeamNotificationMetadata = {
  // Stamped by the producing task (e.g. process-usage-limits) so the generic
  // `notification_sent` analytics event can be fired on delivery without
  // reverse-mapping the Loops template id. The communication bucket is the
  // row's own notification_type (usage_alert = informational threshold
  // warning, subscription_alert = the subscription was actually updated).
  // The root level is sacred — all read-only audit context lives under
  // `tracking`: `threshold` carries the crossed percent on warnings,
  // `new_plan_post_limit` the plan a subscription_alert's update landed on.
  // The channel + provider are added by this consumer. Absent for untracked
  // notifications.
  notification_category?: string;
  tracking?: {
    threshold?: number;
    usage_count?: number;
    current_limit?: number;
    plan_post_limit?: number | null;
    suggested_plan_post_limit?: number | null;
    new_plan_post_limit?: number | null;
    period_start?: string;
  };
  data?: {
    loops?: LoopsMetadata;
  };
  results?: Array<{
    delivery_type: "email";
    email?: string;
    status: "sent" | "failed" | "skipped";
    deliveryCalled: boolean;
    statusCode?: number;
    error?: string;
  }>;
};

type EmailDeliveryResult = NonNullable<
  TeamNotificationMetadata["results"]
>[number];

const LOOPS_API_KEY = process.env.LOOPS_API_KEY || "";
const LOOPS_TRANSACTIONAL_URL = "https://app.loops.so/api/v1/transactional";

const supabaseClient = createClient<Database>(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
);

const getTeamContactEmail = async (
  teamId: string,
): Promise<string | undefined> => {
  logger.info("Fetching team contact email", { teamId });

  const { data: team, error: teamError } = await supabaseClient
    .from("teams")
    .select("billing_email, user:users!created_by (email)")
    .eq("id", teamId)
    .single();

  if (!team || teamError) {
    logger.error("Unable to fetch team", { error: teamError });
    throw new Error("Unable to select team");
  }

  logger.info("Resolved team contact email", {
    teamId,
    hasBillingEmail: Boolean(team.billing_email),
    hasOwnerEmail: Boolean(team.user?.email),
  });

  return team.billing_email || team.user?.email;
};

async function sendEmailNotification(
  notification: TeamNotification,
): Promise<EmailDeliveryResult> {
  logger.info("Starting email notification delivery", {
    notificationId: notification.id,
    teamId: notification.team_id,
    notificationType: notification.notification_type,
  });

  if (!LOOPS_API_KEY) {
    logger.error("LOOPS_API_KEY is not configured", {
      notificationId: notification.id,
      teamId: notification.team_id,
    });
    return {
      delivery_type: "email",
      status: "failed",
      deliveryCalled: false,
      error: "LOOPS_API_KEY is not configured",
    };
  }

  const metadata = (notification.meta_data as TeamNotificationMetadata) || {};
  const loopsMetadata = metadata.data?.loops;
  const transactionalEmailId = loopsMetadata?.transactional_id;

  logger.info("Parsed Loops metadata", {
    notificationId: notification.id,
    teamId: notification.team_id,
    hasLoopsMetadata: Boolean(loopsMetadata),
    hasTransactionalId: Boolean(transactionalEmailId),
    dataVariableKeys: Object.keys(loopsMetadata?.data || {}),
  });

  if (!transactionalEmailId) {
    logger.error("Loops transactional_id not set", {
      notificationId: notification.id,
      teamId: notification.team_id,
    });
    return {
      delivery_type: "email",
      status: "failed",
      deliveryCalled: false,
      error: "Loops transactional_id not set",
    };
  }

  try {
    logger.info("Resolving email target for notification", {
      notificationId: notification.id,
      teamId: notification.team_id,
    });

    const email = await getTeamContactEmail(notification.team_id);

    logger.info("Resolved email target for notification", {
      notificationId: notification.id,
      teamId: notification.team_id,
      email,
    });

    if (!email) {
      logger.error("No contact email found for team notification", {
        notificationId: notification.id,
        teamId: notification.team_id,
      });
      return {
        delivery_type: "email",
        status: "skipped",
        deliveryCalled: false,
        error: "No contact email found for team notification",
      };
    }

    const deliveryCalled = true;

    logger.info("Sending Loops transactional email request", {
      notificationId: notification.id,
      teamId: notification.team_id,
      email,
      transactionalEmailId,
      messageLength: notification.message?.length || 0,
    });

    const response = await fetch(LOOPS_TRANSACTIONAL_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${LOOPS_API_KEY}`,
      },
      body: JSON.stringify({
        email,
        transactionalId: transactionalEmailId,
        dataVariables: {
          message: notification.message,
          ...(loopsMetadata?.data || {}),
        },
      }),
    });

    logger.info("Received Loops transactional email response", {
      notificationId: notification.id,
      teamId: notification.team_id,
      email,
      status: response.status,
      ok: response.ok,
    });

    if (!response.ok) {
      const responseBody = await response.text().catch(() => "");
      logger.error("Failed to send Loops transactional email", {
        notificationId: notification.id,
        teamId: notification.team_id,
        email,
        status: response.status,
        responseBody,
      });
      return {
        delivery_type: "email",
        email,
        status: "failed",
        deliveryCalled,
        statusCode: response.status,
        error: responseBody || "Failed to send Loops transactional email",
      };
    }

    logger.info("Sent team notification email", {
      notificationId: notification.id,
      teamId: notification.team_id,
      email,
    });

    return {
      delivery_type: "email",
      email,
      status: "sent",
      deliveryCalled,
      statusCode: response.status,
    };
  } catch (error) {
    logger.error("Unable to process Loops transactional email", {
      notificationId: notification.id,
      teamId: notification.team_id,
      error,
    });

    return {
      delivery_type: "email",
      status: "failed",
      deliveryCalled: false,
      error:
        error instanceof Error ? error.message : "Unknown email delivery error",
    };
  }
}

/**
 * Fire `notification_sent` once a channel confirms delivery. One generic event
 * spans every outbound notification: `channel`, `notification_category`,
 * `notification_type`, and `threshold` are top-level properties, while
 * channel-specific details are namespaced by channel (`email_*` here) — so
 * adding SMS/push later means a new `channel` value and a `sms_*`/`push_*`
 * namespace, never a new event. `system_triggered: true` marks automation.
 * Best-effort: never throws into the delivery path.
 *
 * Identity: the person is the **actual recipient**, resolved from the address we
 * sent to. When that email belongs to a real user we attribute to their auth id
 * so the event merges with their existing person profile (browser identify);
 * otherwise we fall back to the email itself so an external billing contact is
 * still captured rather than dropped or misattributed to the team owner. Either
 * way the `team` group is attached — team-level reporting is group-aggregated
 * regardless of which person received the message.
 *
 * Dedupe is team + channel + notification type + threshold + billing period +
 * suggested tier, so a retried cron pass collapses while a genuine escalation
 * to a higher tier, a higher threshold crossing (or a second channel) still
 * counts.
 */
async function trackNotificationSent({
  notification,
  channel,
  recipientEmail,
  channelProperties,
}: {
  notification: TeamNotification;
  channel: string;
  /** The address the notification was actually delivered to. */
  recipientEmail: string;
  /** Channel-namespaced details, e.g. `email_provider`, `email_template_id`. */
  channelProperties?: Record<string, unknown>;
}): Promise<void> {
  try {
    const metadata = (notification.meta_data as TeamNotificationMetadata) || {};

    if (!metadata.notification_category) {
      // Only categorized notifications (usage emails today) emit this event;
      // skip anything uncategorized rather than firing an unattributable
      // event.
      return;
    }

    const { data: recipientUser } = await supabaseClient
      .from("users")
      .select("id")
      .eq("email", recipientEmail)
      .limit(1)
      .maybeSingle();

    const distinctId = recipientUser?.id ?? recipientEmail;

    const tracking = metadata.tracking ?? {};
    const periodStart = tracking.period_start ?? notification.created_at;

    await captureServerEvent({
      distinctId,
      event: "notification_sent",
      teamId: notification.team_id,
      properties: {
        // Link the person to their email so an email-keyed recipient (no user
        // row) is still identifiable, and a resolved user keeps it in sync.
        $set: { email: recipientEmail },
        team_id: notification.team_id,
        channel,
        recipient_is_user: Boolean(recipientUser),
        notification_id: notification.id,
        notification_type: notification.notification_type,
        notification_category: metadata.notification_category,
        threshold: tracking.threshold ?? null,
        system_triggered: true,
        usage_count: tracking.usage_count ?? null,
        current_limit: tracking.current_limit ?? null,
        plan_post_limit: tracking.plan_post_limit ?? null,
        suggested_plan_post_limit: tracking.suggested_plan_post_limit ?? null,
        new_plan_post_limit: tracking.new_plan_post_limit ?? null,
        ...channelProperties,
      },
      dedupeKey: deterministicUuid(
        `notification_sent:${notification.team_id}:${channel}:${notification.notification_type}:${tracking.threshold ?? ""}:${periodStart}:${tracking.new_plan_post_limit ?? tracking.suggested_plan_post_limit ?? ""}`,
      ),
    });
  } catch (error) {
    logger.error("Failed to track notification_sent", {
      notificationId: notification.id,
      teamId: notification.team_id,
      error,
    });
  }
}

export const processTeamNotification = task({
  id: "process-team-notification",
  maxDuration: 300,
  retry: { maxAttempts: 1 },
  run: async (payload: TeamNotification) => {
    const deliveryResults: EmailDeliveryResult[] = [];

    logger.info("Processing team notification", {
      notificationId: payload.id,
      teamId: payload.team_id,
      deliveryType: payload.delivery_types,
      notificationType: payload.notification_type,
    });

    try {
      for (const deliveryType of payload.delivery_types) {
        logger.info("Processing delivery type", {
          notificationId: payload.id,
          teamId: payload.team_id,
          deliveryType,
        });

        switch (deliveryType) {
          case "email": {
            const result = await sendEmailNotification(payload);
            deliveryResults.push(result);

            if (result.status === "sent" && result.email) {
              // Fire at the honest delivery moment, not when the email was
              // queued — so the event reflects a real send, not just an attempt.
              // Channel, provider, and the resolved recipient come from here (the
              // dispatcher); the semantic intent comes from the notification
              // metadata.
              const metadata =
                (payload.meta_data as TeamNotificationMetadata) || {};
              await trackNotificationSent({
                notification: payload,
                channel: "email",
                recipientEmail: result.email,
                channelProperties: {
                  email_provider: "loops",
                  email_template_id:
                    metadata.data?.loops?.transactional_id ?? null,
                },
              });
            }

            logger.info("Completed delivery type", {
              notificationId: payload.id,
              teamId: payload.team_id,
              deliveryType,
              result,
            });
            break;
          }
          default: {
            logger.warn("Unsupported team notification delivery type", {
              notificationId: payload.id,
              deliveryType: deliveryType,
            });
            break;
          }
        }
      }
    } catch (error) {
      logger.error("Unable to deliver notification", {
        notificationId: payload.id,
        teamId: payload.team_id,
        error,
      });
    } finally {
      const metadata = (payload.meta_data as TeamNotificationMetadata) || {};
      const results = Array.isArray(metadata.results) ? metadata.results : [];
      const payloadToInsert: TeamNotification = {
        ...payload,
        meta_data: {
          ...metadata,
          results: [...results, ...deliveryResults],
        } as Json,
      };

      logger.info("Saving notification", {
        notificationId: payload.id,
        teamId: payload.team_id,
        existingResultCount: results.length,
        newResultCount: deliveryResults.length,
        totalResultCount: results.length + deliveryResults.length,
      });

      // Upsert on the notification id: a first attempt inserts the row, and
      // a retried attempt (the producer re-dispatches the same row when a
      // prior delivery never succeeded) appends its results to that same
      // record instead of minting a duplicate row per attempt.
      const { data: insertedNotification, error } = await supabaseClient
        .from("team_notifications")
        .upsert(payloadToInsert)
        .select()
        .single();

      if (error) {
        logger.error("Unable to save team notification", {
          notificationId: payload.id,
          teamId: payload.team_id,
          error,
        });
      } else {
        logger.info("Inserted notification", {
          id: insertedNotification.id,
          originalNotificationId: payload.id,
          teamId: payload.team_id,
        });
      }
    }
  },
});
