import { expect, test } from "bun:test";

const harness = String.raw`
import { expect, mock } from "bun:test";
import { jsonToLex, BlobRef } from "@atproto/api";
mock.module("@trigger.dev/sdk", () => ({ task: definition => definition }));
const scenario = process.env.SCENARIO;
const caption = scenario.startsWith("caption");
const calls = [];
const blob = { $type: "blob", ref: { $link: "bafkreigh2akiscaildcw4535x3ql5ojybhbnckcb27pww36r7oe4qzwqsu" }, mimeType: caption ? "text/vtt" : "image/png", size: 8 };
globalThis.fetch = mock(async (input, init) => {
  const request = input instanceof Request ? input : new Request(input, init);
  calls.push(request.url);
  if (request.url.startsWith("https://media.example/")) {
    if (scenario.endsWith("status")) return new Response("no", { status: 404 });
    const content = scenario.endsWith("oversize") ? "x".repeat(caption ? 20001 : 1000001) : scenario.endsWith("invalid") ? "not vtt" : caption ? "WEBVTT\n\n00:00.000 --> 00:01.000\nHello\n" : "image";
    return new Response(content, { headers: { "content-type": scenario.endsWith("mime") ? "text/html" : caption ? "text/vtt; charset=utf-8" : "image/png" } });
  }
  expect(request.url).toBe("https://custom-pds.example/xrpc/com.atproto.repo.uploadBlob");
  expect(request.headers.get("authorization")).toBe("Bearer token");
  expect(request.headers.get("content-type")).toBe(caption ? "text/vtt" : "image/png");
  expect(await request.text()).toBe(caption ? "WEBVTT\n\n00:00.000 --> 00:01.000\nHello\n" : "image");
  return Response.json({ blob });
});
const { uploadBlueskyCaptions, uploadBlueskyExternalCard } = await import("../upload-bluesky-media.ts");
const auth = { service: "https://custom-pds.example", session: { did: "did:plc:test", handle: "test.example", accessJwt: "token", refreshJwt: "refresh", active: true } };
const card = { uri: "https://page.example", title: "", description: "", ...(scenario === "card-no-thumb" ? {} : { thumb_url: "https://media.example/thumb" }) };
const run = () => caption ? uploadBlueskyCaptions.run({ ...auth, captions: [{ lang: "en", url: "https://media.example/caption.vtt" }, { lang: "fr", url: "https://media.example/fr.vtt" }] }) : uploadBlueskyExternalCard.run({ ...auth, card });
if (["caption-invalid", "caption-oversize", "caption-status", "card-oversize", "card-status", "card-mime"].includes(scenario)) {
  await expect(run()).rejects.toThrow();
  expect(calls).toHaveLength(1);
} else {
  const output = jsonToLex(JSON.parse(JSON.stringify(await run())));
  if (caption) { expect(output.map(c => c.lang)).toEqual(["en", "fr"]); for (const c of output) expect(c.file).toBeInstanceOf(BlobRef); }
  else { expect(output.external.uri).toBe(card.uri); expect(output.external.title).toBe(""); expect(output.external.description).toBe(""); if (scenario === "card-no-thumb") expect(calls).toEqual([]); else expect(output.external.thumb).toBeInstanceOf(BlobRef); }
}
`;

for (const scenario of [
  "caption",
  "caption-invalid",
  "caption-oversize",
  "caption-status",
  "card",
  "card-no-thumb",
  "card-oversize",
  "card-status",
  "card-mime",
]) {
  test(`Bluesky explicit assets: ${scenario}`, async () => {
    const child = Bun.spawn([process.execPath, "--eval", harness], {
      cwd: __dirname,
      env: { ...process.env, SCENARIO: scenario },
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
