import { task } from "@trigger.dev/sdk";
import type { PostMedia } from "../post.types";
import { TimestampedArray } from "../timestamped-array";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { finished, pipeline } from "node:stream/promises";

type LinkedInMediaPayload = {
  medium: Pick<PostMedia, "url" | "type">;
  authorUrn: string;
  accessToken: string;
  apiVersion: string;
};

type LinkedInMediaUploadResult = {
  requests: Record<string, unknown>[];
  responses: Record<string, unknown>[];
} & (
  | { success: true; urn: string }
  | {
      success: false;
      message: string;
      error: { name: string; message: string; stack?: string };
    }
);

// https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/documents-api
// "The file size can't exceed 100MB and 300 pages."
const LINKEDIN_MAX_DOCUMENT_BYTES = 100 * 1024 * 1024;

class LinkedInMediaUploader {
  requests = new TimestampedArray();
  responses = new TimestampedArray();

  async upload(payload: LinkedInMediaPayload): Promise<string> {
    return payload.medium.type === "document"
      ? this.#createDocumentMedia(payload)
      : payload.medium.type === "video"
        ? this.#createVideoMedia(payload)
        : this.#createMedia(payload);
  }

  // Safely parse empty or non-JSON LinkedIn error bodies.
  async #parseJsonSafe(response: Response): Promise<any> {
    const text = await response.text();
    if (!text) return {};
    try {
      return JSON.parse(text);
    } catch {
      return {};
    }
  }

  async #streamUploadFile({
    uploadUrl,
    method,
    fileRes,
    accessToken,
    contentType,
  }: {
    uploadUrl: string;
    method: "PUT" | "POST";
    fileRes: Response;
    accessToken: string;
    contentType: string;
  }): Promise<Response> {
    const contentLength = fileRes.headers.get("content-length");

    return fetch(uploadUrl, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": contentType,
        ...(contentLength ? { "Content-Length": contentLength } : {}),
      },
      body: fileRes.body,
      // Required by Node/undici fetch for streaming request bodies.
      duplex: "half",
    });
  }

  async #createDocumentMedia({
    medium,
    authorUrn,
    accessToken,
    apiVersion,
  }: LinkedInMediaPayload): Promise<string> {
    this.requests.push({
      initializeUploadRequest: { owner: authorUrn },
    });

    // The download is independent of initializeUpload; keep both concurrent.
    const [initializeResponse, fileRes] = await Promise.all([
      fetch("https://api.linkedin.com/rest/documents?action=initializeUpload", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          "Linkedin-Version": apiVersion,
          "X-Restli-Protocol-Version": "2.0.0",
        },
        body: JSON.stringify({
          initializeUploadRequest: { owner: authorUrn },
        }),
      }),
      fetch(medium.url),
    ]);

    const initializeData = await this.#parseJsonSafe(initializeResponse);
    this.responses.push({ initializeDocumentUploadResponse: initializeData });

    const uploadUrl = initializeData?.value?.uploadUrl;
    const documentUrn = initializeData?.value?.document;

    if (!initializeResponse.ok || !uploadUrl || !documentUrn) {
      // Release the concurrent download when initialization fails.
      await fileRes.body?.cancel().catch(() => undefined);
      throw new Error(
        `Failed to initialize LinkedIn document upload: ${initializeResponse.status} ${initializeResponse.statusText}`,
      );
    }

    if (!fileRes.ok || !fileRes.body) {
      await fileRes.body?.cancel().catch(() => undefined);
      throw new Error(
        `Failed to download document for upload: ${fileRes.status} ${fileRes.statusText}`,
      );
    }

    // Check headers before reading the body, without an extra round trip.
    const contentLength = fileRes.headers.get("content-length");
    if (contentLength && Number(contentLength) > LINKEDIN_MAX_DOCUMENT_BYTES) {
      await fileRes.body.cancel().catch(() => undefined);
      throw new Error(
        `Document exceeds LinkedIn's 100MB upload limit (${contentLength} bytes)`,
      );
    }

    const contentType =
      fileRes.headers.get("content-type") || "application/pdf";

    const uploadResponse = await this.#streamUploadFile({
      uploadUrl,
      method: "PUT",
      fileRes,
      accessToken,
      contentType,
    });

    if (!uploadResponse.ok) {
      throw new Error(
        `Failed to upload document: ${uploadResponse.status} ${uploadResponse.statusText}`,
      );
    }

    this.responses.push({ uploadDocumentResponse: uploadResponse.status });
    return documentUrn;
  }

  async #createMedia({
    medium,
    authorUrn,
    accessToken,
    apiVersion,
  }: LinkedInMediaPayload): Promise<string> {
    this.requests.push({ initializeUploadRequest: { owner: authorUrn } });
    const registerResponse = await fetch(
      "https://api.linkedin.com/rest/images?action=initializeUpload",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          "Linkedin-Version": apiVersion,
          "X-Restli-Protocol-Version": "2.0.0",
        },
        body: JSON.stringify({
          initializeUploadRequest: { owner: authorUrn },
        }),
      },
    );

    const registerData = await this.#parseJsonSafe(registerResponse);
    this.responses.push({ initializeImageUploadResponse: registerData });

    if (
      !registerResponse.ok ||
      !registerData.value?.uploadUrl ||
      !registerData.value?.image
    ) {
      throw new Error(
        `Failed to initialize LinkedIn image upload: ${registerResponse.status} ${JSON.stringify(registerData)}`,
      );
    }

    const uploadUrl = registerData.value.uploadUrl;
    const asset = registerData.value.image;

    const fileRes = await fetch(medium.url);
    if (!fileRes.ok || !fileRes.body) {
      await fileRes.body?.cancel().catch(() => undefined);
      throw new Error(
        `Failed to download media for upload: ${fileRes.status} ${fileRes.statusText}`,
      );
    }

    const contentType = fileRes.headers.get("content-type") || "image/jpeg";

    const uploadResponse = await this.#streamUploadFile({
      uploadUrl,
      method: "PUT",
      fileRes,
      accessToken,
      contentType,
    });

    if (!uploadResponse.ok) {
      throw new Error(
        `Failed to upload media: ${uploadResponse.status} ${uploadResponse.statusText}`,
      );
    }

    this.responses.push({ uploadResponse: uploadResponse.status });
    return asset;
  }

  async #createVideoMedia({
    medium,
    authorUrn,
    accessToken,
    apiVersion,
  }: LinkedInMediaPayload): Promise<string> {
    // Spool once to disk: initializeUpload needs the exact size, and each part
    // needs a replayable byte range. Never buffer a whole video in worker memory.
    const directory = await mkdtemp(join(tmpdir(), "linkedin-video-"));
    const path = join(directory, "video.mp4");
    const headers = {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      "Linkedin-Version": apiVersion,
      "X-Restli-Protocol-Version": "2.0.0",
    };
    try {
      const source = await fetch(medium.url);
      if (!source.ok || !source.body) {
        await source.body?.cancel().catch(() => undefined);
        throw new Error(
          `Failed to download video for upload: ${source.status}`,
        );
      }
      let size = 0;
      await pipeline(
        Readable.fromWeb(
          source.body as unknown as import("node:stream/web").ReadableStream,
        ),
        new Transform({
          transform(chunk, _encoding, callback) {
            size += chunk.length;
            callback(
              size > 500 * 1024 * 1024
                ? new Error("LinkedIn video exceeds the 500MB limit")
                : null,
              chunk,
            );
          },
        }),
        createWriteStream(path),
      );
      if (!size) throw new Error("LinkedIn video is empty");
      const body = {
        initializeUploadRequest: {
          owner: authorUrn,
          fileSizeBytes: size,
          uploadCaptions: false,
          uploadThumbnail: false,
        },
      };
      this.requests.push(body);
      const initialized = await fetch(
        "https://api.linkedin.com/rest/videos?action=initializeUpload",
        { method: "POST", headers, body: JSON.stringify(body) },
      );
      const data = await this.#parseJsonSafe(initialized);
      this.responses.push({ initializeVideoUploadResponse: data });
      const value = data.value;
      if (
        !initialized.ok ||
        !value?.video ||
        typeof value.uploadToken !== "string" ||
        !Array.isArray(value.uploadInstructions) ||
        !value.uploadInstructions.length
      ) {
        throw new Error(
          `Failed to initialize LinkedIn video upload: ${initialized.status}`,
        );
      }
      const uploadedPartIds: string[] = [];
      let nextByte = 0;
      for (const part of value.uploadInstructions) {
        if (
          !Number.isSafeInteger(part.firstByte) ||
          !Number.isSafeInteger(part.lastByte) ||
          part.firstByte !== nextByte ||
          part.lastByte < part.firstByte ||
          part.lastByte >= size ||
          !part.uploadUrl
        ) {
          throw new Error("Invalid LinkedIn video upload byte ranges");
        }
        const stream = createReadStream(path, {
          start: part.firstByte,
          end: part.lastByte,
        });
        const closed = finished(stream).catch(() => undefined);
        let response: Response;
        try {
          response = await fetch(part.uploadUrl, {
            method: "PUT",
            headers: {
              "Content-Type": "application/octet-stream",
              "Content-Length": String(part.lastByte - part.firstByte + 1),
            },
            // Node/undici accepts Node readable streams with duplex: half.
            body: stream as unknown as BodyInit,
            duplex: "half",
          });
        } finally {
          stream.destroy();
          await closed;
        }
        const etag = response.headers.get("etag");
        this.responses.push({ uploadVideoPartResponse: response.status });
        if (!response.ok || !etag)
          throw new Error(
            `Failed to upload LinkedIn video part or missing ETag: ${response.status}`,
          );
        uploadedPartIds.push(etag);
        nextByte = part.lastByte + 1;
      }
      if (nextByte !== size)
        throw new Error("Incomplete LinkedIn video upload byte ranges");
      const finalizeBody = {
        finalizeUploadRequest: {
          video: value.video,
          uploadToken: value.uploadToken,
          uploadedPartIds,
        },
      };
      this.requests.push(finalizeBody);
      const finalized = await fetch(
        "https://api.linkedin.com/rest/videos?action=finalizeUpload",
        { method: "POST", headers, body: JSON.stringify(finalizeBody) },
      );
      this.responses.push({ finalizeVideoUploadResponse: finalized.status });
      if (!finalized.ok)
        throw new Error(
          `Failed to finalize LinkedIn video upload: ${finalized.status}`,
        );
      return value.video;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}

export const uploadLinkedInMedia = task({
  id: "upload-linkedin-media",
  machine: "medium-1x",
  retry: { maxAttempts: 2, outOfMemory: { machine: "large-1x" } },
  run: async (
    payload: LinkedInMediaPayload,
    { ctx },
  ): Promise<LinkedInMediaUploadResult> => {
    const uploader = new LinkedInMediaUploader();
    try {
      const urn = await uploader.upload(payload);
      return {
        success: true,
        urn,
        requests: uploader.requests,
        responses: uploader.responses,
      };
    } catch (error) {
      if (ctx.attempt.number < 2) throw error;
      const message = error instanceof Error ? error.message : String(error);
      // Return final diagnostics as output; thrown task errors lose API fields.
      return {
        success: false,
        message,
        error: {
          name: error instanceof Error ? error.name : "Error",
          message,
          stack: error instanceof Error ? error.stack : undefined,
        },
        requests: uploader.requests,
        responses: uploader.responses,
      };
    }
  },
});
