import { expect, test } from "bun:test";

const harness = String.raw`
import { expect, mock } from "bun:test";
import { existsSync } from "node:fs";
mock.module("@trigger.dev/sdk", () => ({ task: (value) => value }));
const { uploadLinkedInMedia } = await import("../upload-linkedin-media.ts");
const scenario = process.env.SCENARIO;
const payload = { medium: { type: "video", url: "https://source.example/video" }, authorUrn: "urn:li:person:123", accessToken: "token", apiVersion: "202611" };
const calls = [];
const paths = [];
let part = 0;
globalThis.fetch = async (url, init) => {
  calls.push(url);
  if (url === payload.medium.url) return new Response("0123456789");
  if (url.includes("api.linkedin.com")) {
    expect(init.headers["Linkedin-Version"]).toBe("202611");
    expect(init.headers.Authorization).toBe("Bearer token");
  }
  if (url.includes("initializeUpload")) {
    expect(JSON.parse(init.body)).toEqual({ initializeUploadRequest: { owner: payload.authorUrn, fileSizeBytes: 10, uploadCaptions: false, uploadThumbnail: false } });
    if (scenario === "init-error") return new Response("no", { status: 403 });
    return Response.json({ value: { video: "urn:li:video:1", uploadToken: "", uploadInstructions: [
      { firstByte: 0, lastByte: scenario === "bad-range" ? 11 : 3, uploadUrl: "https://upload.example/1" },
      { firstByte: 4, lastByte: 9, uploadUrl: "https://upload.example/2" },
    ] } });
  }
  if (url.includes("upload.example")) {
    expect(init.method).toBe("PUT");
    expect(init.duplex).toBe("half");
    paths.push(init.body.path);
    expect(init.headers.Authorization).toBeUndefined();
    const buffers = [];
    for await (const chunk of init.body) buffers.push(chunk);
    const text = Buffer.concat(buffers).toString();
    expect(text).toBe(part === 0 ? "0123" : "456789");
    expect(init.headers["Content-Length"]).toBe(String(text.length));
    part++;
    if (scenario === "part-error") return new Response(null, { status: 500 });
    return new Response(null, { headers: scenario === "missing-etag" ? {} : { etag: '"part-' + part + '"' } });
  }
  if (url.includes("finalizeUpload")) {
    expect(JSON.parse(init.body)).toEqual({ finalizeUploadRequest: { video: "urn:li:video:1", uploadToken: "", uploadedPartIds: ['"part-1"', '"part-2"'] } });
    return new Response(null, { status: scenario === "finalize-error" ? 500 : 200 });
  }
  throw new Error("Unexpected URL " + url);
};
const result = await uploadLinkedInMedia.run(payload, { ctx: { attempt: { number: 2 } } });
expect(result.success).toBe(scenario === "success");
for (const path of paths) expect(existsSync(path)).toBe(false);
if (scenario === "success") expect(result.urn).toBe("urn:li:video:1");
else expect(result.message).toBeTruthy();
if (["init-error", "bad-range", "part-error", "missing-etag"].includes(scenario)) expect(calls.some((url) => url.includes("finalizeUpload"))).toBe(false);
`;

for (const scenario of [
  "success",
  "init-error",
  "bad-range",
  "part-error",
  "missing-etag",
  "finalize-error",
]) {
  test(`LinkedIn multipart video: ${scenario}`, async () => {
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
    expect({ exitCode, output: stdout + stderr }).toEqual({
      exitCode: 0,
      output: "",
    });
  });
}
