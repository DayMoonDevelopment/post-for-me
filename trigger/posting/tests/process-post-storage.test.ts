import { afterEach, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import type { IndividualPostData, Post } from "../post.types";

// Task and client mocks must not leak into other tests' module caches.
if (!process.env.PFM_PROCESS_POST_STORAGE_TEST_CHILD) {
  test("process-post storage payloads in an isolated process", async () => {
    const child = Bun.spawn([process.execPath, "test", __filename], {
      cwd: __dirname,
      env: { ...process.env, ZENITH_MEDIA_PERCENTAGE: "0", PFM_PROCESS_POST_STORAGE_TEST_CHILD: "1" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect({ exitCode, output: exitCode === 0 ? "" : stdout + stderr }).toEqual({
      exitCode: 0,
      output: "",
    });
  });
} else {
  const originalMediaServerRedisUrl = process.env.MEDIA_SERVER_REDIS_URL;
  const credentials = {
    provider: "facebook",
    app_id: "project-app-id",
    app_secret: "project-app-secret",
  };
  const project = {
    projectId: "project-id",
    isSystemProject: false,
    teamId: "team-id",
    stripeCustomerId: "customer-id",
  };
  const post: Post = {
    id: "post-id",
    project_id: "project-id",
    api_key: "api-key-id",
    caption: "caption",
    post_at: "2026-11-05T00:00:00Z",
    social_post_provider_connections: ["account-1", "account-2"].map((id) => ({
      social_provider_connections: {
        id,
        provider: "facebook",
        social_provider_user_name: id,
        social_provider_user_id: id,
        access_token: "access-token",
        refresh_token: null,
        access_token_expires_at: null,
        refresh_token_expires_at: null,
        social_provider_metadata: {},
      },
    })),
    social_post_media: [],
    social_post_configurations: [],
  };
  const medium = {
    id: "image-id",
    url: "https://media.example.com/localized.jpg",
    thumbnail_url: "",
    type: "image",
    position: 0,
  };
  const credentialsEq = mock(async () => ({ data: [credentials], error: null }));
  const credentialsSelect = mock((_selection: string) => ({ eq: credentialsEq }));
  const updatedSingle = mock(async (): Promise<{ data: (Post & { status: string }) | null; error: { message: string } | null }> => ({
    data: { ...post, status: "processed" },
    error: null,
  }));
  const updatedOrder = mock(() => ({ single: updatedSingle }));
  const updatedSelect = mock(() => ({ order: updatedOrder }));
  const updatedEq = mock(() => ({ select: updatedSelect }));
  const update = mock(() => ({ eq: updatedEq }));
  const insertResults = mock((_results: unknown[]) => ({ select: async () => ({ data: [], error: null }) }));
  const projectLookup = mock(async () => ({ data: { team_id: project.teamId, is_system: project.isSystemProject, teams: { stripe_customer_id: project.stripeCustomerId } }, error: null }));
  const from = mock((table: string) => {
    if (table === "projects") return { select: () => ({ eq: () => ({ single: projectLookup }) }) };
    if (table === "social_provider_app_credentials") return { select: credentialsSelect };
    if (table === "social_posts") return { update };
    if (table === "social_post_results") return { insert: insertResults };
    throw new Error(`Unexpected table: ${table}`);
  });
  const getKey = mock(async () => ({ data: { enabled: true } }));
  const batchTriggerAndWait = mock(async (id: string, _items: unknown[]): Promise<{ runs: any[] }> => {
    if (id === "process-live-medium" || id === "process-post-medium") {
      return { runs: [{ ok: true, output: medium }] };
    }
    if (id === "post-to-platform") return { runs: [] };
    throw new Error(`Unexpected batch task: ${id}`);
  });
  const triggerAndWait = mock(async (_id: string, _payload: IndividualPostData) => ({ ok: true }));
  const trigger = mock(async (id: string, _payload: unknown) => {
    return { id: `${id}-run-id` };
  });
  const batchTrigger = mock(async () => {});
  const addTags = mock(async (_tags: string | string[], _requestOptions?: unknown) => {});
  const logError = mock();
  const logWarn = mock();
  const waitFor = mock(async () => {});
  const enqueueCleanup = mock(async (_redisUrl: string, _postId: string) => {});

  mock.module("../../media/media-server", () => ({ enqueueMediaServerPostCleanup: enqueueCleanup }));
  mock.module("@supabase/supabase-js", () => ({ createClient: () => ({ from }) }));
  mock.module("@unkey/api", () => ({ Unkey: class { keys = { getKey }; } }));
  mock.module("@trigger.dev/sdk", () => ({
    task: (definition: unknown) => definition,
    tasks: { batchTriggerAndWait, triggerAndWait, trigger, batchTrigger },
    tags: { add: addTags },
    logger: { info: mock(), warn: logWarn, error: logError },
    wait: { for: waitFor },
  }));

  let run: (payload: { index: number; post: Post }) => Promise<unknown>;
  let runLegacy: typeof run;
  beforeAll(async () => {
    const { processPost } = await import("../process-post");
    const task = processPost as unknown as { run: (payload: import("../process-post").ProcessPostPayload) => Promise<unknown> };
    run = (payload) => task.run({ ...payload, project });
    runLegacy = task.run;
  });
  beforeEach(() => {
    process.env.ZENITH_MEDIA_PERCENTAGE = "0";
    delete process.env.MEDIA_SERVER_REDIS_URL;
    for (const fn of [
      credentialsEq, credentialsSelect, updatedSingle, updatedOrder,
      updatedSelect, updatedEq, update, from, getKey, batchTriggerAndWait,
      triggerAndWait, trigger, batchTrigger, addTags, logError, logWarn, waitFor,
      enqueueCleanup, projectLookup,
    ]) fn.mockClear();
  });
  afterEach(() => {
    if (originalMediaServerRedisUrl === undefined) {
      delete process.env.MEDIA_SERVER_REDIS_URL;
    } else {
      process.env.MEDIA_SERVER_REDIS_URL = originalMediaServerRedisUrl;
    }
  });

  test("publishes old payloads by loading project billing context", async () => {
    await runLegacy({ index: 0, post });
    expect(projectLookup).toHaveBeenCalledTimes(1);
    expect(batchTriggerAndWait).toHaveBeenCalledWith("post-to-platform", expect.arrayContaining([
      expect.objectContaining({ payload: expect.objectContaining(project) }),
    ]));
  });

  for (const { percentage, mode } of ["0", "100"].flatMap((percentage) =>
    ["configured", "disabled"].map((mode) => ({ percentage, mode })))) {
    test(`media server ${mode}, Zenith ${percentage}%: propagates backend without scheduling shadow`, async () => {
      process.env.ZENITH_MEDIA_PERCENTAGE = percentage;
      const backend = percentage === "0" ? "trigger" : "zenith";
      if (mode !== "disabled") {
        process.env.MEDIA_SERVER_REDIS_URL = "redis://shadow.example.com";
      }
      const configCredentials = {
        access_token: "config-token", refresh_token: "config-refresh-token",
        api_key: "config-api-key", app_id: credentials.app_id, app_secret: credentials.app_secret,
      };
      const input: Post = {
        ...post,
        social_post_provider_connections: post.social_post_provider_connections.map(
          ({ social_provider_connections: connection }) => ({
            social_provider_connections: { ...connection, refresh_token: "refresh-token" },
          }),
        ),
        social_post_media: [{
          id: medium.id, url: "https://external.example.com/original.jpg",
          thumbnail_url: "https://external.example.com/thumbnail.jpg",
          thumbnail_timestamp_ms: 1234, provider: null, provider_connection_id: null,
          alt_text: "Private alt text", tags: null, skip_processing: true, index: 0,
        }],
        social_post_configurations: [{
          provider: "facebook", provider_connection_id: null,
          caption: "Private platform caption",
          provider_data: {
            placement: "reels", share_to_feed: false,
            ...configCredentials,
          },
        }, {
          provider: null, provider_connection_id: "account-2",
          caption: "Private account caption",
          provider_data: { placement: "reels", share_to_feed: true, ...configCredentials },
        }],
      };

      await run({ index: 0, post: input });

      expect(addTags).toHaveBeenCalledWith([
        post.id,
        post.project_id,
        `media-processing-backend:${backend}`,
      ], expect.anything());
      const shadowCalls = trigger.mock.calls.filter(([id]) => id === "media-shadow");
      expect(shadowCalls).toEqual([]);
      expect(trigger.mock.calls.map(([id]) => id)).toEqual(["process-webhooks"]);
      expect(batchTriggerAndWait.mock.calls.map(([id]) => id)).toEqual([
        backend === "trigger" ? "process-post-medium" : "process-live-medium", "post-to-platform",
      ]);
      expect(batchTriggerAndWait.mock.calls[0][1]).toEqual([{
        payload: { medium: {
          mediaProcessingBackend: backend,
          postId: post.id,
          id: medium.id, url: "https://external.example.com/original.jpg",
          thumbnail_url: "https://external.example.com/thumbnail.jpg",
          thumbnail_timestamp_ms: 1234, provider: null, provider_connection_id: null,
          alt_text: "Private alt text", tags: null, skip_processing: true, position: 0,
        } },
      }]);
      const published = batchTriggerAndWait.mock.calls[1][1] as { payload: IndividualPostData }[];
      expect(published).toHaveLength(2);
      for (const [index, { payload }] of published.entries()) {
        expect(payload).toMatchObject({
          account: { id: `account-${index + 1}`, access_token: "access-token", refresh_token: "refresh-token" },
          media: [{ ...medium, mediaProcessingBackend: backend, postId: post.id }], appCredentials: credentials,
        });
      }
      expect(triggerAndWait).not.toHaveBeenCalled();
      expect(batchTrigger).not.toHaveBeenCalled();
      expect(logError).not.toHaveBeenCalled();
      expect(update).toHaveBeenCalledWith({ status: "processed" });
      if (backend === "zenith" && mode === "disabled") {
        expect(logWarn).toHaveBeenCalledWith("Failed to queue post media cleanup", { postId: post.id });
        expect(enqueueCleanup).not.toHaveBeenCalled();
      } else {
        expect(logWarn).not.toHaveBeenCalled();
        if (backend === "zenith") expect(enqueueCleanup).toHaveBeenCalledWith("redis://shadow.example.com", post.id);
        else expect(enqueueCleanup).not.toHaveBeenCalled();
      }
    });
  }

  test("Zenith cleanup follows all sequential stories and confirmed status, before the webhook", async () => {
    process.env.ZENITH_MEDIA_PERCENTAGE = "100";
    process.env.MEDIA_SERVER_REDIS_URL = "redis://media.example.com";
    const events: string[] = [];
    triggerAndWait.mockImplementationOnce(async () => { events.push("story-1"); return { ok: true }; });
    triggerAndWait.mockImplementationOnce(async () => { events.push("story-2"); return { ok: true }; });
    updatedSingle.mockImplementationOnce(async () => {
      events.push("processed");
      return { data: { ...post, status: "processed" }, error: null };
    });
    enqueueCleanup.mockImplementationOnce(async () => { events.push("cleanup-enqueued"); });
    trigger.mockImplementationOnce(async () => { events.push("webhook"); return { id: "webhook-run" }; });
    await run({ index: 0, post: {
      ...post,
      social_post_media: [{
        id: medium.id, url: medium.url, thumbnail_url: null, thumbnail_timestamp_ms: null,
        provider: null, provider_connection_id: null, alt_text: null, tags: null, skip_processing: true, index: 0,
      }],
      social_post_configurations: [{ provider: "facebook", provider_connection_id: null, caption: null, provider_data: { placement: "stories" } }],
    } });
    expect(events).toEqual(["story-1", "story-2", "processed", "cleanup-enqueued", "webhook"]);
    expect(enqueueCleanup).toHaveBeenCalledTimes(1);
  });

  test.each(["error", "missing"])("does not clean up without a confirmed status update: %s", async (outcome) => {
    process.env.ZENITH_MEDIA_PERCENTAGE = "100";
    process.env.MEDIA_SERVER_REDIS_URL = "redis://media.example.com";
    updatedSingle.mockResolvedValueOnce({ data: null, error: outcome === "error" ? { message: "update failed" } : null });
    await run({ index: 0, post });
    expect(enqueueCleanup).not.toHaveBeenCalled();
  });

  test("cleanup enqueue failure does not prevent the completion webhook or change results", async () => {
    process.env.ZENITH_MEDIA_PERCENTAGE = "100";
    process.env.MEDIA_SERVER_REDIS_URL = "redis://media.example.com";
    enqueueCleanup.mockRejectedValueOnce(new Error("redis://user:secret@media.example.com"));
    await expect(run({ index: 0, post })).resolves.toBeUndefined();
    expect(logWarn).toHaveBeenCalledWith("Failed to queue post media cleanup", { postId: post.id });
    expect(trigger).toHaveBeenCalledWith("process-webhooks", expect.anything());
    expect(insertResults).not.toHaveBeenCalled();
  });

  test("a failed publish still cleans up once the post is processed", async () => {
    process.env.ZENITH_MEDIA_PERCENTAGE = "100";
    process.env.MEDIA_SERVER_REDIS_URL = "redis://media.example.com";
    batchTriggerAndWait.mockResolvedValueOnce({ runs: [{ ok: false, error: { message: "publish failed" } }] });
    await run({ index: 0, post });
    expect(update).toHaveBeenCalledWith({ status: "processed" });
    expect(enqueueCleanup).toHaveBeenCalledTimes(1);
  });

  for (const normalizationFails of [false, true]) {
    test(`batches Trigger localization and video normalization, normalization fails=${normalizationFails}`, async () => {
      const inputMedia = [
        { id: "video", index: 9, skip_processing: false, provider_connection_id: "account-1" },
        { id: "image", index: 2, skip_processing: false, provider_connection_id: null },
        { id: "skipped-video", index: 4, skip_processing: true, provider_connection_id: null },
        { id: "other-video", index: 5, skip_processing: false, provider_connection_id: "account-1" },
      ].map((item) => ({
        ...item, url: `https://source.example/${item.id}`, thumbnail_url: null,
        thumbnail_timestamp_ms: null, provider: null, alt_text: "preserved alt", tags: null,
      }));
      const localized = inputMedia.map((item) => ({
        ...item, postId: post.id, type: item.id === "image" ? "image" : "video", position: item.index,
        thumbnail_url: "", mediaProcessingBackend: "trigger" as const,
      }));
      batchTriggerAndWait.mockImplementationOnce(async () => ({
        runs: localized.map((output) => ({ ok: true, output })),
      }));
      batchTriggerAndWait.mockImplementationOnce(async () => ({
        runs: [localized[0], localized[3]].map((output, index) => normalizationFails && index === 0
          ? { ok: false, error: { message: "Normalization failed" } }
          : { ok: true, output: { ...output, url: `https://normalized.example/${output.id}` } }),
      }));

      await run({ index: 0, post: { ...post, social_post_media: inputMedia } });

      expect(batchTriggerAndWait.mock.calls.map(([id]) => id)).toEqual([
        "process-post-medium", "ffmpeg-process-video", "post-to-platform",
      ]);
      expect(batchTriggerAndWait.mock.calls[0][1]).toHaveLength(4);
      expect(batchTriggerAndWait.mock.calls[1][1]).toEqual(
        [localized[0], localized[3]].map((medium) => ({ payload: { medium } })),
      );
      const published = batchTriggerAndWait.mock.calls[2][1] as { payload: IndividualPostData }[];
      expect(published.map(({ payload }) => payload.account.id)).toEqual(
        normalizationFails ? ["account-2"] : ["account-1", "account-2"],
      );
      const defaults = published.find(({ payload }) => payload.account.id === "account-2")!;
      expect(defaults.payload.media.map((item) => item.id)).toEqual(["image", "skipped-video"]);
      if (!normalizationFails) {
        expect(published[0].payload.media.map((item) => item.id)).toEqual(["other-video", "video"]);
        expect(published[0].payload.media[0]).toMatchObject({
          url: "https://normalized.example/other-video", alt_text: "preserved alt", mediaProcessingBackend: "trigger",
        });
      } else {
        expect(insertResults).toHaveBeenCalledWith([
          expect.objectContaining({ provider_connection_id: "account-1", success: false }),
        ]);
      }
      expect(triggerAndWait).not.toHaveBeenCalled();
    });
  }

  test.each(["0", "100"])("failed account override cannot fall back; independent account publishes completed defaults in index order at %s%% Zenith", async (percentage) => {
    process.env.ZENITH_MEDIA_PERCENTAGE = percentage;
    const inputMedia = [
      { id: "last", index: 9, provider_connection_id: null },
      { id: "failed-override", index: 0, provider_connection_id: "account-1" },
      { id: "first", index: 2, provider_connection_id: null },
    ].map((item) => ({
      url: `https://source.example/${item.id}`, thumbnail_url: null, thumbnail_timestamp_ms: null,
      provider: null, alt_text: "preserved alt", tags: [{ id: "tag", type: "user", platform: "facebook" }], skip_processing: false, ...item,
    }));
    batchTriggerAndWait.mockImplementationOnce(async () => ({ runs: inputMedia.map((item) => item.id === "failed-override"
      ? { ok: false, error: { message: "Zenith failed" } }
      : { ok: true, output: { ...item, url: `https://zenith.example/${item.id}`, thumbnail_url: "", type: "image", position: item.index } }) }));
    await run({ index: 0, post: { ...post, social_post_media: inputMedia } });
    const publish = batchTriggerAndWait.mock.calls.find(([id]) => id === "post-to-platform")!;
    const payloads = publish[1] as { payload: IndividualPostData }[];
    expect(payloads).toHaveLength(1);
    expect(payloads[0].payload.account.id).toBe("account-2");
    expect(payloads[0].payload.media.map((m) => m.url)).toEqual(["https://zenith.example/first", "https://zenith.example/last"]);
    expect(payloads[0].payload.media[0]).toMatchObject({ alt_text: "preserved alt", tags: inputMedia[0].tags });
    expect(insertResults).toHaveBeenCalledWith([expect.objectContaining({
      provider_connection_id: "account-1",
      success: false,
      error_message: "Media failed to process, please check media URLs",
    })]);
  });

  for (const isSystem of [true, false]) {
    for (const story of [false, true]) {
      test(`${story ? "sequential stories" : "normal batch"} preserves is_system=${isSystem} and project credentials`, async () => {
        project.isSystemProject = isSystem;
        const input: Post = {
          ...post,
          social_post_media: story ? [{
            id: medium.id, url: "https://external.example.com/image.jpg",
            thumbnail_url: null, thumbnail_timestamp_ms: null,
            provider: null, provider_connection_id: null,
            alt_text: null, tags: null, skip_processing: true, index: 0,
          }] : [],
          social_post_configurations: story ? [{
            provider: "facebook", provider_connection_id: null,
            caption: null, provider_data: { placement: "stories" },
          }] : [],
        };

        await run({ index: 0, post: input });

        expect(logError).not.toHaveBeenCalled();
        expect(getKey).toHaveBeenCalledWith({ keyId: post.api_key });
        expect(waitFor).not.toHaveBeenCalled();
        expect(from.mock.calls).toEqual([["social_provider_app_credentials"], ["social_posts"]]);
        expect(credentialsSelect).toHaveBeenCalledWith("provider,app_id,app_secret");
        expect(credentialsEq).toHaveBeenCalledWith("project_id", post.project_id);
        const tagRequestOptions = {
          retry: {
            maxAttempts: 3,
            minTimeoutInMs: 1_000,
            maxTimeoutInMs: 5_000,
            factor: 2,
            randomize: true,
          },
        };
        expect(addTags.mock.calls).toEqual([
          [[post.id, post.project_id, "media-processing-backend:trigger"], tagRequestOptions],
          [project.teamId, tagRequestOptions],
        ]);
        expect(update).toHaveBeenCalledWith({ status: "processed" });
        expect(updatedEq).toHaveBeenCalledWith("id", post.id);
        expect(updatedOrder).toHaveBeenCalledWith("index", { referencedTable: "social_post_media" });
        expect(updatedSingle).toHaveBeenCalledTimes(1);
        expect(trigger).toHaveBeenCalledWith("process-webhooks", expect.objectContaining({
          projectId: post.project_id,
          eventType: "social.post.updated",
          eventData: expect.objectContaining({ id: post.id, status: "processed" }),
        }));
        expect(batchTrigger).not.toHaveBeenCalled();

        const batches = batchTriggerAndWait.mock.calls;
        expect(batches.map(([id]) => id)).toEqual(story
          ? ["process-post-medium"] : ["post-to-platform"]);
        const payloads = story
          ? triggerAndWait.mock.calls.map(([id, payload]) => {
            expect(id).toBe("post-to-platform");
            return payload;
          })
          : (batches[0][1] as { payload: IndividualPostData }[]).map(({ payload }) => payload);
        expect(triggerAndWait).toHaveBeenCalledTimes(story ? 2 : 0);
        expect(payloads).toHaveLength(2);
        for (const [index, payload] of payloads.entries()) {
          expect(payload).toMatchObject({
            isSystemProject: isSystem,
            appCredentials: credentials,
            projectId: post.project_id,
            teamId: project.teamId,
            stripeCustomerId: project.stripeCustomerId,
            account: { id: `account-${index + 1}` },
            media: story ? [medium] : [],
            platformConfig: story ? { placement: "stories" } : {},
          });
          expect(payload.appCredentials).toBe(credentials);
        }
      });
    }
  }
}
