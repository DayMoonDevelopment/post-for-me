import { AtpAgent } from "@atproto/api";
import type {
  AtpSessionData,
  BlobRef,
  AppBskyEmbedExternal,
  AppBskyEmbedVideo,
} from "@atproto/api";
import { task } from "@trigger.dev/sdk";
import { JSDOM } from "jsdom";
import fetch from "node-fetch";

type Auth = { service: string; session: AtpSessionData };

function createAgent({ service, session }: Auth): AtpAgent {
  const agent = new AtpAgent({ service });
  // resumeSession performs getSession and can refresh; reuse the parent's live session.
  agent.sessionManager.session = session;
  return agent;
}

// These small assets are uploaded in a child task, never downloaded in the posting worker.
async function downloadAsset(
  url: string,
  maxBytes: number,
): Promise<{ bytes: Uint8Array; mime: string }> {
  const response = await globalThis.fetch(url);
  if (!response.ok)
    throw new Error(`Bluesky asset download failed: ${response.status}`);
  if (Number(response.headers.get("content-length")) > maxBytes)
    throw new Error(`Bluesky asset exceeds ${maxBytes} bytes`);
  if (!response.body) throw new Error("Bluesky asset has no body");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes)
        throw new Error(`Bluesky asset exceeds ${maxBytes} bytes`);
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return {
    bytes: Buffer.concat(chunks),
    mime: response.headers.get("content-type")?.split(";")[0] ?? "",
  };
}

export const uploadBlueskyCaptions = task({
  id: "upload-bluesky-captions",
  machine: "medium-1x",
  retry: { maxAttempts: 2 },
  run: async ({
    captions,
    ...auth
  }: Auth & { captions: { lang: string; url: string }[] }): Promise<
    AppBskyEmbedVideo.Caption[]
  > => {
    const agent = createAgent(auth);
    const result: AppBskyEmbedVideo.Caption[] = [];
    for (const caption of captions) {
      const { bytes } = await downloadAsset(caption.url, 20000);
      if (
        !/^\uFEFF?WEBVTT(?:[ \t]|\r?\n|$)/.test(
          new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        )
      ) {
        throw new Error("Bluesky captions must be UTF-8 WebVTT files");
      }
      const { data } = await agent.uploadBlob(bytes, { encoding: "text/vtt" });
      result.push({ lang: caption.lang, file: data.blob });
    }
    return result;
  },
});

export const uploadBlueskyExternalCard = task({
  id: "upload-bluesky-external-card",
  machine: "medium-1x",
  retry: { maxAttempts: 2 },
  run: async ({
    card,
    ...auth
  }: Auth & {
    card: {
      uri: string;
      title: string;
      description: string;
      thumb_url?: string;
    };
  }): Promise<AppBskyEmbedExternal.Main> => {
    const { thumb_url, ...external } = card;
    let thumb: BlobRef | undefined;
    if (thumb_url !== undefined) {
      const { bytes, mime } = await downloadAsset(thumb_url, 1000000);
      if (!["image/jpeg", "image/png", "image/webp"].includes(mime))
        throw new Error("Bluesky card thumbnail must be JPEG, PNG or WebP");
      const { data } = await createAgent(auth).uploadBlob(bytes, {
        encoding: mime,
      });
      thumb = data.blob;
    }
    return {
      $type: "app.bsky.embed.external",
      external: { ...external, ...(thumb ? { thumb } : {}) },
    };
  },
});

export const uploadBlueskyImage = task({
  id: "upload-bluesky-image",
  machine: "medium-1x",
  retry: { maxAttempts: 2, outOfMemory: { machine: "large-1x" } },
  run: async ({
    url,
    encoding,
    ...auth
  }: Auth & { url: string; encoding: string }): Promise<BlobRef> => {
    const response = await globalThis.fetch(url);
    const file = await response.blob();
    const buffer = Buffer.from(await file.arrayBuffer());
    const result = await createAgent(auth).uploadBlob(buffer, { encoding });
    return result.data.blob;
  },
});

export const uploadBlueskyLinkPreview = task({
  id: "upload-bluesky-link-preview",
  machine: "medium-1x",
  retry: { maxAttempts: 2, outOfMemory: { machine: "large-1x" } },
  run: async ({
    url,
    ...auth
  }: Auth & { url: string }): Promise<{
    $type: string;
    external: {
      uri: string;
      title: string | null;
      description: string | null;
      thumb?: BlobRef;
    };
  } | null> => {
    try {
      const response = await fetch(url);
      const html = await response.text();
      const dom = new JSDOM(html);
      const document = dom.window.document;
      const card: {
        uri: string;
        title: string | null;
        description: string | null;
        thumb?: BlobRef;
      } = {
        uri: url,
        title: "",
        description: "",
      };
      const titleTag = document.querySelector('meta[property="og:title"]');
      const descriptionTag = document.querySelector(
        'meta[property="og:description"]',
      );
      const imageTag = document.querySelector('meta[property="og:image"]');
      card.title = titleTag
        ? titleTag.getAttribute("content")
        : document.querySelector("title")?.textContent || "";
      if (descriptionTag) {
        card.description = descriptionTag.getAttribute("content");
      } else {
        const metaDesc = document.querySelector('meta[name="description"]');
        card.description = metaDesc ? metaDesc.getAttribute("content") : "";
      }
      if (imageTag) {
        let imageUrl = imageTag.getAttribute("content") || "";
        if (!imageUrl.startsWith("http")) {
          const urlObj = new URL(url);
          imageUrl = imageUrl.startsWith("/")
            ? `${urlObj.protocol}//${urlObj.host}${imageUrl}`
            : `${urlObj.protocol}//${urlObj.host}/${imageUrl}`;
        }
        const imageResponse = await fetch(imageUrl);
        const imageBuffer = await imageResponse.arrayBuffer();
        const { data: uploadData } = await createAgent(auth).uploadBlob(
          new Uint8Array(imageBuffer),
          {
            encoding: imageResponse.headers.get("content-type") || "image/jpeg",
          },
        );
        if (uploadData?.blob) card.thumb = uploadData.blob;
      }
      return { $type: "app.bsky.embed.external", external: card };
    } catch (error) {
      console.error("Error creating embed card:", error);
      return null;
    }
  },
});
