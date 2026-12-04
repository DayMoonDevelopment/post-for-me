import { expect, test } from "bun:test";

// Each process uses the real upgraded SDK, including HTTP serialization and lexicons.
const harness = String.raw`
import { expect, mock, spyOn } from "bun:test";
import { AtpAgent, lexicons, jsonToLex } from "@atproto/api";
const scenario = process.env.SCENARIO;
const cid = "bafkreigh2akiscaildcw4535x3ql5ojybhbnckcb27pww36r7oe4qzwqsu";
const ref = { uri: "at://did:plc:target/app.bsky.feed.post/3abc", cid };
const blob = { $type: "blob", ref: { $link: cid }, mimeType: "image/png", size: 8 };
const session = { did: "did:plc:test", handle: "test.example", accessJwt: "token", refreshJwt: "refresh", active: true };
const requests = [];
const children = [];
globalThis.fetch = mock(async (input, init) => {
  const request = input instanceof Request ? input : new Request(input, init);
  expect(request.headers.get("authorization")).toBe("Bearer token");
  if (request.url.includes("com.atproto.identity.resolveHandle?")) return Response.json({ did: "did:plc:mentioned" });
  if (request.url.endsWith("getServiceAuth?aud=did%3Aweb%3Absky.social&lxm=com.atproto.repo.uploadBlob") || request.url.includes("getServiceAuth?")) return Response.json({ token: "service-token" });
  const body = await request.json();
  requests.push(body);
  if (request.url.endsWith("applyWrites")) {
    for (const write of body.writes) lexicons.assertValidRecord(write.collection, jsonToLex(write.value));
    if (scenario === "gate-failure") return Response.json({ error: "InvalidRequest", message: "gate denied" }, { status: 400 });
    return Response.json({});
  }
  expect(request.url).toBe("https://bsky.social/xrpc/com.atproto.repo.createRecord");
  lexicons.assertValidRecord("app.bsky.feed.post", jsonToLex(body.record));
  return Response.json({ uri: "at://did:plc:test/app.bsky.feed.post/3abc", cid });
});
const child = mock(async (id, payload) => {
  children.push({ id, payload });
  if (scenario === "caption-failure" && id === "upload-bluesky-captions") return { ok: false, error: { message: "bad vtt" } };
  if (scenario === "card-failure" && id === "upload-bluesky-external-card") return { ok: false, error: { message: "bad image" } };
  if (id === "transform-buffered-image") return { ok: true, output: { url: "https://media.example/image", width: 100, height: 100, mimeType: "image/png" } };
  if (id === "upload-bluesky-image") return { ok: true, output: blob };
  if (id === "upload-bluesky-video") return { ok: true, output: { success: true, requests: [], responses: [], width: 100, height: 100, jobStatus: { jobId: "job", blob: { ...blob, mimeType: "video/mp4" } } } };
  if (id === "upload-bluesky-captions") return { ok: true, output: payload.captions.map(c => ({ lang: c.lang, file: { ...blob, mimeType: "text/vtt" } })) };
  if (id === "upload-bluesky-external-card") return { ok: true, output: { $type: "app.bsky.embed.external", external: { uri: payload.card.uri, title: payload.card.title, description: payload.card.description, thumb: blob } } };
  throw new Error("Unexpected child " + id);
});
mock.module("@trigger.dev/sdk/v3", () => ({ tasks: { triggerAndWait: child }, logger: { error() {} }, wait: { for: async () => {} } }));
spyOn(AtpAgent.prototype, "resumeSession").mockImplementation(async function(s) { this.sessionManager.session = s; return { data: s }; });
console.error = () => {};
const { BlueskyPostClient } = await import("../bluesky-post-client.ts");
const { resolvePlatformConfiguration } = await import("../../resolve-platform-configuration.ts");
const { validateBlueskyConfiguration } = await import("../../bluesky-configuration.ts");
const client = new BlueskyPostClient({ app_id: "app", app_secret: "secret" });
await client.refreshAccessToken({ access_token: "token", refresh_token: "refresh", social_provider_user_name: session.handle, social_provider_user_id: session.did, access_token_expires_at: new Date() });
let config = {};
let media = [];
const image = { type: "image", url: "https://media.example/original", alt_text: "Image alt" };
if (scenario.startsWith("quote")) config.quote = ref;
if (scenario === "metadata") config = { langs: ["en", "pt-BR"], tags: ["extra"], self_labels: ["nudity"], reply: { root: ref, parent: { ...ref, uri: "at://did:plc:target/app.bsky.feed.post/3def" } } };
if (scenario === "facets") config.quote = ref;
if (["quote-image", "quote-gallery", "gallery-5", "gallery-10", "images-4", "too-many-images"].includes(scenario)) media = Array.from({ length: scenario === "quote-image" ? 1 : scenario === "images-4" ? 4 : scenario === "gallery-10" ? 10 : scenario === "too-many-images" ? 11 : 5 }, () => image);
if (["video", "quote-video", "caption-failure"].includes(scenario)) { media = [{ ...image, type: "video", alt_text: "" }]; config.video_captions = [{ lang: "en", url: "https://media.example/caption.vtt" }]; }
if (["external", "quote-external", "card-failure", "card-with-media"].includes(scenario)) config.external = { uri: "https://page.example", title: "", description: "", thumb_url: "https://media.example/thumb" };
if (scenario === "card-with-media") media = [image];
if (scenario === "captions-without-video") config.video_captions = [];
if (scenario === "mixed-media") media = [image, { ...image, type: "video" }];
if (scenario === "document") media = [{ ...image, type: "document" }];
if (["gates", "gate-failure", "reply-with-gate"].includes(scenario)) config = { allow_quotes: false, reply_controls: { allow: [] } };
if (scenario === "reply-with-gate") config.reply = { root: ref, parent: ref };
if (scenario === "gate-rules") config.reply_controls = { allow: [{ type: "mention" }, { type: "follower" }, { type: "following" }, { type: "list", list: "at://did:plc:test/app.bsky.graph.list/3abc" }] };
if (scenario === "overrides") config = resolvePlatformConfiguration({ allow_quotes: false, langs: ["en"], external: { uri: "https://old.example", title: "old", description: "old" } }, { allow_quotes: true, langs: [], external: { uri: "https://new.example", title: "", description: "" } });
if (scenario === "override-false") config = resolvePlatformConfiguration({ allow_quotes: true, reply_controls: { allow: [{ type: "mention" }] } }, { allow_quotes: false, reply_controls: { allow: [] } });
if (scenario === "bad-ref") config.quote = { uri: "https://bsky.app/profile/test/post/123", cid };
if (scenario === "bad-controls") config.reply_controls = { allow: [{ type: "unknown" }] };
if (scenario === "bad-language") config.langs = ["not a language"];
if (scenario === "bad-label") config.self_labels = ["experimental"];
if (scenario === "null-boolean") config.allow_quotes = null;
if (scenario === "zero-boolean") config.allow_quotes = 0;
if (scenario === "defaults") expect(validateBlueskyConfiguration({})).toEqual([]);
const result = await client.post({ postId: "post", account: { id: "account", social_provider_user_name: session.handle }, caption: scenario === "facets" ? "hello #tag https://example.com @someone.com" : "hello #tag", media, platformConfig: config });
const invalid = ["too-many-images", "card-with-media", "captions-without-video", "mixed-media", "document", "reply-with-gate", "bad-ref", "bad-controls", "bad-language", "bad-label", "null-boolean", "zero-boolean"];
const failed = invalid.includes(scenario) || ["gate-failure", "caption-failure", "card-failure"].includes(scenario);
expect(result.success, JSON.stringify(result)).toBe(!failed);
if (invalid.includes(scenario)) { expect(requests).toEqual([]); expect(children).toEqual([]); }
if (scenario === "caption-failure" || scenario === "card-failure") expect(requests).toEqual([]);
if (!failed) {
  const request = requests.at(-1);
  const post = request.record ?? request.writes[0].value;
  expect(post.facets[0].features[0]).toEqual({ $type: "app.bsky.richtext.facet#tag", tag: "tag" });
  if (scenario === "facets") {
    const features = post.facets.flatMap(f => f.features);
    expect(features).toContainEqual({ $type: "app.bsky.richtext.facet#link", uri: "https://example.com" });
    expect(features).toContainEqual({ $type: "app.bsky.richtext.facet#mention", did: "did:plc:mentioned" });
  }
  if (scenario === "metadata") {
    expect(post.langs).toEqual(config.langs); expect(post.tags).toEqual(["extra"]);
    expect(post.labels).toEqual({ $type: "com.atproto.label.defs#selfLabels", values: [{ val: "nudity" }] });
    expect(post.reply).toEqual(config.reply);
  }
  if (scenario === "defaults") for (const field of ["langs", "tags", "labels", "reply", "embed"]) expect(post[field]).toBeUndefined();
  if (scenario.startsWith("quote")) expect(post.embed.$type).toBe(scenario === "quote" ? "app.bsky.embed.record" : "app.bsky.embed.recordWithMedia");
  const embed = post.embed?.media ?? post.embed;
  if (scenario.includes("gallery")) { expect(embed.$type).toBe("app.bsky.embed.gallery"); expect(embed.items).toHaveLength(media.length); expect(embed.items[0].alt).toBe("Image alt"); }
  if (scenario === "images-4" || scenario === "quote-image") expect(embed.images).toHaveLength(media.length);
  if (scenario === "video" || scenario === "quote-video") { expect(embed.alt).toBe(""); expect(embed.captions[0].lang).toBe("en"); expect(embed.captions[0].file.mimeType).toBe("text/vtt"); expect(children.at(-1).payload.captions).toEqual(config.video_captions); }
  if (scenario.includes("external")) { expect(embed.external.title).toBe(""); expect(children[0].payload.card).toEqual(config.external); }
  if (scenario === "gates" || scenario === "gate-rules" || scenario === "overrides" || scenario === "override-false") {
    expect(requests).toHaveLength(1);
    expect(request.validate).toBe(true);
    expect(request.repo).toBe(session.did);
    for (const write of request.writes) expect(write.rkey).toBe(request.writes[0].rkey);
    for (const write of request.writes.slice(1)) expect(write.value.post).toBe(result.provider_post_id);
    if (scenario === "gates" || scenario === "override-false") { expect(request.writes[1].value.allow).toEqual([]); expect(request.writes[2].value.embeddingRules).toEqual([{ $type: "app.bsky.feed.postgate#disableRule" }]); }
    if (scenario === "gate-rules") expect(request.writes[1].value.allow.map(r => r.$type)).toEqual(["mention", "follower", "following", "list"].map(r => "app.bsky.feed.threadgate#" + r + "Rule"));
    if (scenario === "overrides") { expect(post.langs).toEqual([]); expect(post.embed.external.uri).toBe("https://new.example"); expect(request.writes[1].value.embeddingRules).toEqual([]); }
  }
}
`;

for (const scenario of [
  "defaults",
  "facets",
  "metadata",
  "quote",
  "quote-image",
  "quote-gallery",
  "quote-video",
  "quote-external",
  "external",
  "video",
  "gallery-5",
  "gallery-10",
  "images-4",
  "too-many-images",
  "card-with-media",
  "captions-without-video",
  "mixed-media",
  "document",
  "gates",
  "gate-rules",
  "gate-failure",
  "overrides",
  "override-false",
  "reply-with-gate",
  "bad-ref",
  "bad-controls",
  "bad-language",
  "bad-label",
  "null-boolean",
  "zero-boolean",
  "caption-failure",
  "card-failure",
]) {
  test(`Bluesky stable options: ${scenario}`, async () => {
    const child = Bun.spawn([process.execPath, "--eval", harness], {
      cwd: __dirname,
      env: { ...process.env, ZENITH_MEDIA_PERCENTAGE: "0", SCENARIO: scenario },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect({ stdout, stderr, exitCode }).toEqual({
      stdout: "",
      stderr: "",
      exitCode: 0,
    });
  });
}
