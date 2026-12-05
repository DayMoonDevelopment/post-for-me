import { beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import type { PostMedia, SocialAccount } from "../../post.types";

// Keep SDK module mocks and global fetch confined to a separate test process.
if (!process.env.LINKEDIN_TEST_CHILD) {
  test("LinkedIn existing flows through the real upload child", async () => {
    const child = Bun.spawn([process.execPath, "test", __filename], {
      cwd: `${__dirname}/../../..`,
      env: { ...process.env, LINKEDIN_TEST_CHILD: "1" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect({ exitCode, output: exitCode ? stdout + stderr : "" }).toEqual({
      exitCode: 0,
      output: "",
    });
  });
} else {
  const transport = <T>(value: T): T => JSON.parse(JSON.stringify(value));
  let inChild = false;
  let uploadRun: (payload: any, context: any) => Promise<any>;
  let LinkedInPostClient: typeof import("../linkedin-post-client").LinkedInPostClient;
  const sdk = {
    task: (definition: any) => {
      uploadRun = definition.run;
      return definition;
    },
    tasks: {
      triggerAndWait: async (id: string, payload: unknown) => {
        expect(id).toBe("upload-linkedin-media");
        expect(Object.keys(payload as object).sort()).toEqual([
          "accessToken",
          "apiVersion",
          "authorUrn",
          "medium",
        ]);
        expect(Object.keys((payload as any).medium).sort()).toEqual([
          "type",
          "url",
        ]);
        inChild = true;
        try {
          let output;
          try {
            output = await uploadRun(transport(payload), {
              ctx: { attempt: { number: 1 } },
            });
          } catch {
            output = await uploadRun(transport(payload), {
              ctx: { attempt: { number: 2 } },
            });
          }
          return { ok: true, output: transport(output) };
        } finally {
          inChild = false;
        }
      },
    },
  };
  mock.module("@trigger.dev/sdk", () => sdk);
  beforeAll(async () => {
    await import("../../uploads/upload-linkedin-media");
    ({ LinkedInPostClient } = await import("../linkedin-post-client"));
  });

  type FetchCall = { url: string; init?: RequestInit };

  let calls: FetchCall[] = [];
  let handler: (url: string, init?: RequestInit) => Response = defaultHandler;

  beforeEach(() => {
    calls = [];
    handler = defaultHandler;
    (globalThis as any).fetch = (url: string, init?: RequestInit) => {
      if (!inChild) expect(String(url)).toMatch(/\/rest\/posts/);
      calls.push({ url: String(url), init });
      return Promise.resolve(handler(String(url), init));
    };
  });

  function jsonResponse(
    body: unknown,
    init: { status?: number; headers?: Record<string, string> } = {},
  ): Response {
    return new Response(JSON.stringify(body), {
      status: init.status ?? 200,
      headers: { "content-type": "application/json", ...(init.headers || {}) },
    });
  }

  function defaultHandler(url: string, init?: RequestInit): Response {
    const method = (init?.method || "GET").toUpperCase();
    if (url.includes("/rest/videos?action=initializeUpload"))
      return jsonResponse({
        value: {
          video: "urn:li:video:video-1",
          uploadToken: "",
          uploadInstructions: [
            {
              firstByte: 0,
              lastByte: 11,
              uploadUrl: "https://upload.example.com/video",
            },
          ],
        },
      });
    if (url === "https://upload.example.com/video")
      return new Response(null, { headers: { etag: "part-1" } });
    if (url.includes("/rest/videos?action=finalizeUpload"))
      return new Response(null, { status: 200 });

    if (url.includes("/rest/documents?action=initializeUpload")) {
      return jsonResponse({
        value: {
          uploadUrl: "https://upload.example.com/document",
          document: "urn:li:document:doc-1",
        },
      });
    }

    if (url === "https://upload.example.com/document" && method === "PUT") {
      return new Response(null, { status: 201 });
    }

    if (url.includes("/rest/posts") && method === "POST") {
      return new Response(null, {
        status: 201,
        headers: { "x-restli-id": "urn:li:share:doc-post-1" },
      });
    }

    if (url.includes("/rest/images?action=initializeUpload")) {
      return jsonResponse({
        value: {
          uploadUrl: "https://upload.example.com/media",
          image: "urn:li:image:media-1",
        },
      });
    }

    if (url === "https://upload.example.com/media" && method === "PUT") {
      return new Response(null, { status: 201 });
    }

    if (/^https:\/\/example\.com\/file\./.test(url)) {
      return new Response("binary-bytes", {
        status: 200,
        headers: {
          "content-type": "application/octet-stream",
          "content-length": "13",
        },
      });
    }

    throw new Error(`Unhandled fetch in test: ${method} ${url}`);
  }

  function makeClient(): InstanceType<typeof LinkedInPostClient> {
    return new LinkedInPostClient({
      app_id: "app-id",
      app_secret: "app-secret",
    });
  }

  const personAccount: SocialAccount = {
    provider: "linkedin" as any,
    id: "conn-person",
    social_provider_user_name: "Test User",
    access_token: "access-token",
    refresh_token: null,
    access_token_expires_at: null,
    refresh_token_expires_at: null,
    social_provider_user_id: "12345",
    social_provider_metadata: null,
  };

  const orgAccount: SocialAccount = {
    ...personAccount,
    id: "conn-org",
    social_provider_user_id: "67890",
    social_provider_metadata: { connection_type: "page" },
  };

  const imageMedium: PostMedia = {
    id: "m-image",
    url: "https://example.com/file.jpg",
    type: "image",
  };

  const videoMedium: PostMedia = {
    id: "m-video",
    url: "https://example.com/file.mp4",
    type: "video",
  };

  const documentMedium: PostMedia = {
    id: "m-document",
    url: "https://example.com/file.pdf",
    type: "document",
  };

  function callUrls(): string[] {
    return calls.map((c) => c.url);
  }

  describe("LinkedInPostClient#post — REST publishing", () => {
    test("single image post uses versioned Images and Posts APIs", async () => {
      const client = makeClient();
      const result = await client.post({
        postId: "post-1",
        account: personAccount,
        caption: "hello",
        media: [imageMedium],
      });

      expect(result.success).toBe(true);
      expect(
        callUrls().some((u) =>
          u.includes("/rest/images?action=initializeUpload"),
        ),
      ).toBe(true);
      expect(callUrls().some((u) => u.includes("/v2/"))).toBe(false);
      expect(callUrls().some((u) => u.includes("/rest/documents"))).toBe(false);
      expect(callUrls().some((u) => u.includes("/rest/posts"))).toBe(true);
    });

    test("single video post uses the Videos API", async () => {
      const client = makeClient();
      const result = await client.post({
        postId: "post-2",
        account: personAccount,
        caption: "hello video",
        media: [videoMedium],
      });

      expect(result.success).toBe(true);
      const ugcCall = calls.find((c) => c.url.includes("/rest/posts"));
      const body = JSON.parse(ugcCall!.init!.body as string);
      expect(body.content.media.id).toBe("urn:li:video:video-1");
    });

    test("keeps image order and supplied alt text without using caption as alt text", async () => {
      const media = Array.from({ length: 20 }, (_, i) => ({
        ...imageMedium,
        url: `https://example.com/file.${i}.jpg`,
        alt_text: `image ${i}`,
      }));
      const result = await makeClient().post({
        postId: "images",
        account: personAccount,
        caption: "c".repeat(201),
        media,
      });
      expect(result.success).toBe(true);
      expect(
        callUrls().filter((url) => url.startsWith("https://example.com/")),
      ).toEqual(media.slice(0, 20).map((medium) => medium.url));
      const body = JSON.parse(calls.at(-1)!.init!.body as string);
      expect(body.content.multiImage.images).toHaveLength(20);
      expect(body.content.multiImage.images[0].altText).toBe("image 0");
    });

    test("mixed video and images fail instead of silently dropping media", async () => {
      const result = await makeClient().post({
        postId: "video",
        account: personAccount,
        caption: "caption",
        media: [videoMedium, imageMedium],
      });
      expect(result.success).toBe(false);
      expect(calls).toEqual([]);
    });

    test("article posts do not run an upload", async () => {
      const result = await makeClient().post({
        postId: "article",
        account: personAccount,
        caption: "www.example.com",
        media: [],
      });
      expect(result.success).toBe(true);
      expect(calls).toHaveLength(1);
      const content = JSON.parse(calls[0].init!.body as string).content;
      expect(content.article).toEqual({ source: "https://www.example.com" });
    });

    test("reshares use reshareContext without an upload", async () => {
      const result = await makeClient().post({
        postId: "reshare",
        account: personAccount,
        caption: "caption",
        media: [],
        platformConfig: { reshare_post_id: "123" },
      });
      expect(result.success).toBe(true);
      expect(calls).toHaveLength(1);
      const body = JSON.parse(calls[0].init!.body as string);
      expect(body.reshareContext).toEqual({ parent: "urn:li:ugcPost:123" });
      expect(body.content).toBeUndefined();
    });

    test("organization page account resolves authorUrn to urn:li:organization", async () => {
      const client = makeClient();
      await client.post({
        postId: "post-3",
        account: orgAccount,
        caption: "hello org",
        media: [imageMedium],
      });

      const registerCall = calls.find((c) =>
        c.url.includes("/rest/images?action=initializeUpload"),
      );
      const registerBody = JSON.parse(registerCall!.init!.body as string);
      expect(registerBody.initializeUploadRequest.owner).toBe(
        "urn:li:organization:67890",
      );

      const ugcCall = calls.find((c) => c.url.includes("/rest/posts"));
      const ugcBody = JSON.parse(ugcCall!.init!.body as string);
      expect(ugcBody.author).toBe("urn:li:organization:67890");
    });

    test("returns a descriptive error when registerUpload is rejected", async () => {
      handler = (url, init) => {
        if (url.includes("/rest/images?action=initializeUpload")) {
          return jsonResponse(
            { status: 403, message: "ACCESS_DENIED" },
            { status: 403 },
          );
        }
        return defaultHandler(url, init);
      };

      const client = makeClient();
      const result = await client.post({
        postId: "post-4",
        account: orgAccount,
        caption: "hello world",
        media: [imageMedium],
      });

      expect(result.success).toBe(false);
      expect(result.error_message).toContain(
        "Failed to initialize LinkedIn image upload: 403",
      );
      expect(result.error_message).not.toContain(
        "Cannot read properties of undefined",
      );
      const details = transport(result.details) as any;
      expect(details.error.message).toContain(
        "Failed to initialize LinkedIn image upload: 403",
      );
      expect(details.error.cause.message).toBe(details.error.message);
      expect(details.responses).toEqual([
        expect.objectContaining({
          initializeImageUploadResponse: {
            status: 403,
            message: "ACCESS_DENIED",
          },
        }),
      ]);
      expect(details.requests).toEqual([
        expect.objectContaining({ processMedia: imageMedium }),
        expect.objectContaining({
          initializeUploadRequest: expect.any(Object),
        }),
      ]);
    });
  });

  test("publishes resolved controls and polls on the REST request", async () => {
    const result = await makeClient().post({
      postId: "poll",
      account: personAccount,
      caption: "@[Acme](urn:li:organization:123)",
      media: [],
      platformConfig: {
        visibility: "CONNECTIONS",
        is_reshare_disabled_by_author: false,
        poll: {
          question: "Which?",
          options: ["A", "B"],
          duration: "SEVEN_DAYS",
        },
      },
    });
    expect(result.success).toBe(true);
    expect(calls).toHaveLength(1);
    expect(
      (calls[0].init!.headers as Record<string, string>)["Linkedin-Version"],
    ).toBe(process.env.LINKEDIN_API_VERSION || "202611");
    expect(JSON.parse(calls[0].init!.body as string)).toMatchObject({
      commentary: "@[Acme](urn:li:organization:123)",
      visibility: "CONNECTIONS",
      isReshareDisabledByAuthor: false,
      content: {
        poll: {
          question: "Which?",
          options: [{ text: "A" }, { text: "B" }],
          settings: { duration: "SEVEN_DAYS" },
        },
      },
    });
  });

  describe("LinkedInPostClient#post — document (PDF) posts", () => {
    test("a single document medium publishes via the versioned Documents + Posts API", async () => {
      const client = makeClient();
      const result = await client.post({
        postId: "post-doc-1",
        account: personAccount,
        caption: "check out this doc",
        media: [documentMedium],
      });

      expect(result.success).toBe(true);
      expect(result.provider_post_id).toBe("urn:li:share:doc-post-1");
      expect(result.provider_post_url).toBe(
        "https://www.linkedin.com/feed/update/urn:li:share:doc-post-1",
      );

      expect(
        callUrls().some((u) =>
          u.includes("/rest/documents?action=initializeUpload"),
        ),
      ).toBe(true);
      expect(callUrls().some((u) => u.includes("/rest/posts"))).toBe(true);
      expect(callUrls().some((u) => u.includes("/v2/assets"))).toBe(false);
      expect(callUrls().some((u) => u.includes("/v2/ugcPosts"))).toBe(false);

      const postsCall = calls.find((c) => c.url.includes("/rest/posts"));
      expect(
        (postsCall!.init!.headers as Record<string, string>)[
          "Linkedin-Version"
        ],
      ).toBeTruthy();
      expect(
        (postsCall!.init!.headers as Record<string, string>)[
          "X-Restli-Protocol-Version"
        ],
      ).toBe("2.0.0");
      const postsBody = JSON.parse(postsCall!.init!.body as string);
      expect(postsBody.content.media.id).toBe("urn:li:document:doc-1");

      const uploadCall = calls.find(
        (c) => c.url === "https://upload.example.com/document",
      );
      expect(
        (uploadCall!.init!.headers as Record<string, string>)["Content-Length"],
      ).toBe("13");

      expect(
        (result.details as any).requests.some(
          (r: Record<string, unknown>) => "initializeUploadRequest" in r,
        ),
      ).toBe(true);
      expect(
        (result.details as any).requests.some(
          (r: Record<string, unknown>) =>
            "initializeDocumentUploadRequest" in r,
        ),
      ).toBe(false);
    });

    test("a non-JSON initializeUpload error body is guarded instead of throwing unhandled", async () => {
      handler = (url, init) => {
        if (url.includes("/rest/documents?action=initializeUpload")) {
          return new Response("Internal Server Error", {
            status: 500,
            statusText: "Internal Server Error",
            headers: { "content-type": "text/plain" },
          });
        }
        return defaultHandler(url, init);
      };

      const client = makeClient();
      const result = await client.post({
        postId: "post-doc-5",
        account: personAccount,
        caption: "server hiccup",
        media: [documentMedium],
      });

      expect(result.success).toBe(false);
      expect(result.error_message).toContain(
        "Failed to initialize LinkedIn document upload: 500",
      );
      const details = transport(result.details) as any;
      expect(details.error.cause.message).toContain(
        "Failed to initialize LinkedIn document upload: 500",
      );
      expect(details.responses).toEqual([
        expect.objectContaining({ initializeDocumentUploadResponse: {} }),
      ]);
      expect(details.requests).toEqual([
        expect.objectContaining({ processMedia: documentMedium }),
        expect.objectContaining({
          initializeUploadRequest: { owner: "urn:li:person:12345" },
        }),
      ]);
      expect(callUrls().some((u) => u.includes("/rest/posts"))).toBe(false);
    });

    test("a malformed initializeUpload response is guarded instead of throwing unhandled", async () => {
      handler = (url, init) => {
        if (url.includes("/rest/documents?action=initializeUpload")) {
          // 200 OK but missing the expected `value` shape
          return jsonResponse({});
        }
        return defaultHandler(url, init);
      };

      const client = makeClient();
      const result = await client.post({
        postId: "post-doc-2",
        account: personAccount,
        caption: "broken upload",
        media: [documentMedium],
      });

      expect(result.success).toBe(false);
      expect(result.error_message).toContain(
        "Failed to initialize LinkedIn document upload",
      );
      expect(callUrls().some((u) => u.includes("/rest/posts"))).toBe(false);
    });

    test("mixing a document with other media is rejected without calling LinkedIn", async () => {
      const client = makeClient();
      const result = await client.post({
        postId: "post-doc-3",
        account: personAccount,
        caption: "mixed media",
        media: [documentMedium, imageMedium],
      });

      expect(result.success).toBe(false);
      expect(result.error_message).toContain(
        "LinkedIn document posts support exactly one PDF and no other media",
      );
      expect(calls.length).toBe(0);
    });

    test("more than one document is rejected without calling LinkedIn", async () => {
      const client = makeClient();
      const result = await client.post({
        postId: "post-doc-4",
        account: personAccount,
        caption: "two docs",
        media: [documentMedium, { ...documentMedium, id: "m-document-2" }],
      });

      expect(result.success).toBe(false);
      expect(result.error_message).toContain(
        "LinkedIn document posts support exactly one PDF and no other media",
      );
      expect(calls.length).toBe(0);
    });

    test("sets content.media.title from the caption", async () => {
      const client = makeClient();
      await client.post({
        postId: "post-doc-6",
        account: personAccount,
        caption: "  A great quarterly report  ",
        media: [documentMedium],
      });

      const postsCall = calls.find((c) => c.url.includes("/rest/posts"));
      const postsBody = JSON.parse(postsCall!.init!.body as string);
      expect(postsBody.content.media.title).toBe("A great quarterly report");
      expect(postsBody.commentary).toBe("A great quarterly report");
    });

    test.each([
      ["  Quarterly report  ", "Caption with #hashtags", "Quarterly report"],
      ["x".repeat(201), "Post commentary", "x".repeat(200)],
      [undefined, "  " + "c".repeat(201) + "  ", "c".repeat(200)],
      ["", "  Caption fallback  ", "Caption fallback"],
      ["   ", "  Caption fallback  ", "Caption fallback"],
      ["   ", "   ", "Document"],
      ["Custom title", "   ", "Custom title"],
    ])(
      "resolves document title %p with caption %p to %p",
      async (title, caption, expectedTitle) => {
        const result = await makeClient().post({
          postId: "post-doc-title",
          account: personAccount,
          caption: caption!,
          media: [documentMedium],
          platformConfig: { title },
        });

        expect(result.success).toBe(true);
        const postsCall = calls.find((c) => c.url.includes("/rest/posts"));
        const postsBody = JSON.parse(postsCall!.init!.body as string);
        expect(postsBody.content.media.title).toBe(expectedTitle);
        expect(postsBody.commentary).toBe(caption!.trim() || expectedTitle);
      },
    );

    test("falls back commentary and title to a default when the caption is blank", async () => {
      const client = makeClient();
      const result = await client.post({
        postId: "post-doc-7",
        account: personAccount,
        caption: "   ",
        media: [documentMedium],
      });

      expect(result.success).toBe(true);
      const postsCall = calls.find((c) => c.url.includes("/rest/posts"));
      const postsBody = JSON.parse(postsCall!.init!.body as string);
      expect(postsBody.commentary).toBe("Document");
      expect(postsBody.content.media.title).toBe("Document");
    });

    test("forwards the downloaded file's Content-Type to the document upload PUT", async () => {
      handler = (url, init) => {
        if (url === documentMedium.url) {
          return new Response("%PDF-bytes", {
            status: 200,
            headers: {
              "content-type": "application/pdf",
              "content-length": "10",
            },
          });
        }
        return defaultHandler(url, init);
      };

      const client = makeClient();
      await client.post({
        postId: "post-doc-8",
        account: personAccount,
        caption: "content type check",
        media: [documentMedium],
      });

      const uploadCall = calls.find(
        (c) => c.url === "https://upload.example.com/document",
      );
      expect(
        (uploadCall!.init!.headers as Record<string, string>)["Content-Type"],
      ).toBe("application/pdf");
    });

    test("falls back to application/pdf on the upload PUT when the download has no Content-Type", async () => {
      handler = (url, init) => {
        if (url === documentMedium.url) {
          return new Response("%PDF-bytes", {
            status: 200,
            headers: { "content-length": "10" },
          });
        }
        return defaultHandler(url, init);
      };

      const client = makeClient();
      await client.post({
        postId: "post-doc-9",
        account: personAccount,
        caption: "no content type",
        media: [documentMedium],
      });

      const uploadCall = calls.find(
        (c) => c.url === "https://upload.example.com/document",
      );
      expect(
        (uploadCall!.init!.headers as Record<string, string>)["Content-Type"],
      ).toBe("application/pdf");
    });

    test("rejects documents over LinkedIn's 100MB limit without downloading the body or posting", async () => {
      handler = (url, init) => {
        if (url === documentMedium.url) {
          return new Response("oversized-file-stand-in", {
            status: 200,
            headers: {
              "content-type": "application/pdf",
              // Just over LinkedIn's documented 100MB limit.
              "content-length": String(100 * 1024 * 1024 + 1),
            },
          });
        }
        return defaultHandler(url, init);
      };

      const client = makeClient();
      const result = await client.post({
        postId: "post-doc-10",
        account: personAccount,
        caption: "huge file",
        media: [documentMedium],
      });

      expect(result.success).toBe(false);
      expect(result.error_message).toContain("100MB");
      expect(
        calls.some((c) => c.url === "https://upload.example.com/document"),
      ).toBe(false);
      expect(callUrls().some((u) => u.includes("/rest/posts"))).toBe(false);
    });

    test("cancels the in-flight download when initializeUpload fails", async () => {
      let cancelCalled = false;

      handler = (url, init) => {
        if (url.includes("/rest/documents?action=initializeUpload")) {
          return new Response("Internal Server Error", {
            status: 500,
            statusText: "Internal Server Error",
            headers: { "content-type": "text/plain" },
          });
        }
        if (url === documentMedium.url) {
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("%PDF-bytes"));
              controller.close();
            },
          });
          const realCancel = stream.cancel.bind(stream);
          (stream as any).cancel = (...args: unknown[]) => {
            cancelCalled = true;
            return realCancel(...(args as []));
          };
          return new Response(stream, {
            status: 200,
            headers: {
              "content-type": "application/pdf",
              "content-length": "10",
            },
          });
        }
        return defaultHandler(url, init);
      };

      const client = makeClient();
      const result = await client.post({
        postId: "post-doc-11",
        account: personAccount,
        caption: "init failure",
        media: [documentMedium],
      });

      expect(result.success).toBe(false);
      expect(cancelCalled).toBe(true);
    });

    test("cancels the file stream when the document download itself fails", async () => {
      let cancelCalled = false;

      handler = (url, init) => {
        if (url === documentMedium.url) {
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("error body"));
              controller.close();
            },
          });
          const realCancel = stream.cancel.bind(stream);
          (stream as any).cancel = (...args: unknown[]) => {
            cancelCalled = true;
            return realCancel(...(args as []));
          };
          return new Response(stream, {
            status: 403,
            statusText: "Forbidden",
          });
        }
        return defaultHandler(url, init);
      };

      const client = makeClient();
      const result = await client.post({
        postId: "post-doc-12",
        account: personAccount,
        caption: "download failure",
        media: [documentMedium],
      });

      expect(result.success).toBe(false);
      expect(result.error_message).toContain(
        "Failed to download document for upload: 403",
      );
      expect(cancelCalled).toBe(true);
    });
  });
}
