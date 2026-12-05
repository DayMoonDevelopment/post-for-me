import { tasks } from "@trigger.dev/sdk";
import type { uploadLinkedInMedia } from "../uploads/upload-linkedin-media";
import { PostClient } from "../post-client";
import type {
  LinkedinConfiguration,
  PlatformConfiguration,
  PlatformAppCredentials,
  PostMedia,
  PostResult,
  RefreshTokenResult,
  SocialAccount,
} from "../post.types";
import { buildLinkedInPostBody } from "./linkedin-post-body";

export class LinkedInPostClient extends PostClient {
  supportedMediaTypes = ["image", "video", "document"];
  #clientId: string;
  #clientSecret: string;
  // Keep synchronized with api/src/linkedin/linkedin.service.ts.
  #apiVersion = process.env.LINKEDIN_API_VERSION || "202611";

  constructor(appCredentials: PlatformAppCredentials) {
    super(appCredentials);
    this.#clientId = appCredentials.app_id;
    this.#clientSecret = appCredentials.app_secret;
  }

  async refreshAccessToken(
    account: SocialAccount,
  ): Promise<RefreshTokenResult> {
    const tokenUrl = "https://www.linkedin.com/oauth/v2/accessToken";
    this.requests.push({ refreshRequest: tokenUrl });
    const response = await fetch(tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: account.refresh_token!,
        client_id: this.#clientId,
        client_secret: this.#clientSecret,
      }),
    });
    const data = await response.json();
    if (!response.ok)
      throw new Error(
        `Failed to refresh LinkedIn token: ${data.error_description}`,
      );
    const newExpiresAt = new Date(Date.now() + data.expires_in * 1000);
    newExpiresAt.setSeconds(newExpiresAt.getSeconds() - 300);
    return {
      access_token: data.access_token,
      expires_at: newExpiresAt.toISOString(),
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
    platformConfig?: PlatformConfiguration;
  }): Promise<PostResult> {
    try {
      const authorUrn =
        account.social_provider_metadata?.connection_type === "page"
          ? `urn:li:organization:${account.social_provider_user_id}`
          : `urn:li:person:${account.social_provider_user_id}`;
      const postBody = await buildLinkedInPostBody({
        // The dispatcher selects this client only for LinkedIn accounts. Validate
        // the resolved configuration in the builder before issuing requests.
        author: authorUrn,
        caption,
        media,
        config: platformConfig as LinkedinConfiguration | undefined,
        upload: (medium) => this.#uploadMedia({ medium, authorUrn, account }),
      });
      this.requests.push({ postRequest: postBody });
      const response = await fetch("https://api.linkedin.com/rest/posts", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${account.access_token}`,
          "Content-Type": "application/json",
          "Linkedin-Version": this.#apiVersion,
          "X-Restli-Protocol-Version": "2.0.0",
        },
        body: JSON.stringify(postBody),
      });
      const responseText = await response.text();
      let result: Record<string, unknown> = {};
      try {
        result = responseText ? JSON.parse(responseText) : {};
      } catch {
        result = { body: responseText };
      }
      this.responses.push({ postResponse: result });
      if (!response.ok)
        throw new Error(
          `LinkedIn API error: ${response.status} ${response.statusText}: ${responseText}`,
        );
      const providerPostId =
        response.headers.get("x-restli-id") ||
        (typeof result.id === "string" ? result.id : undefined);
      return {
        success: true,
        provider_connection_id: account.id,
        post_id: postId,
        provider_post_id: providerPostId,
        provider_post_url: providerPostId
          ? `https://www.linkedin.com/feed/update/${providerPostId}`
          : undefined,
        details: { requests: this.requests, responses: this.responses },
      };
    } catch (error) {
      console.error(
        `Failed to post to LinkedIn for account: ${account.id}`,
        error.message,
      );
      return {
        success: false,
        provider_connection_id: account.id,
        post_id: postId,
        error_message: `Failed to post to LinkedIn: ${error.message}`,
        details: {
          error:
            error instanceof Error
              ? {
                  name: error.name,
                  message: error.message,
                  stack: error.stack,
                  cause: error.cause,
                }
              : error,
          requests: this.requests,
          responses: this.responses,
        },
      };
    }
  }

  async #uploadMedia({
    medium,
    authorUrn,
    account,
  }: {
    medium: PostMedia;
    authorUrn: string;
    account: SocialAccount;
  }): Promise<string> {
    this.requests.push({ processMedia: medium });
    const result = await tasks.triggerAndWait<typeof uploadLinkedInMedia>(
      "upload-linkedin-media",
      {
        medium: { url: medium.url, type: medium.type },
        authorUrn,
        accessToken: account.access_token,
        apiVersion: this.#apiVersion,
      },
    );
    if (!result.ok) {
      const error = result.error;
      const message =
        error &&
        typeof error === "object" &&
        "message" in error &&
        typeof error.message === "string"
          ? error.message
          : "Child task failed";
      throw new Error(`Failed to upload LinkedIn media: ${message}`, {
        cause: error,
      });
    }
    this.requests.push(...result.output.requests);
    this.responses.push(...result.output.responses);
    if (!result.output.success)
      throw new Error(result.output.message, { cause: result.output.error });
    return result.output.urn;
  }
}
