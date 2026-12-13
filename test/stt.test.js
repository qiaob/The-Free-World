import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createStt } from "../src/stt.js";

// 一个本地的假语音识别服务：解析 multipart，记录收到的字段
function fakeSttServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const body = await new Response(req, { headers: { "content-type": req.headers["content-type"] } }).formData();
      const reply = await handler(req, body);
      res.writeHead(reply.status ?? 200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(reply.body));
    });
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

test("没有配置 STT_BASE_URL 时不启用服务端识别", () => {
  assert.equal(createStt({}), null);
});

test("把录音按 /audio/transcriptions 的形状转发，并返回识别文本", async () => {
  let seen;
  const server = await fakeSttServer(async (req, form) => {
    const file = form.get("file");
    seen = {
      path: req.url,
      auth: req.headers.authorization,
      model: form.get("model"),
      language: form.get("language"),
      fileType: file.type,
      fileName: file.name,
      bytes: Buffer.from(await file.arrayBuffer()),
      partial: req.headers["x-stt-partial"],
    };
    return { body: { text: " 您好，我看你满头大汗，要不要来瓶水？ " } };
  });
  const { port } = server.address();
  const stt = createStt({ STT_BASE_URL: `http://127.0.0.1:${port}/v1/`, STT_API_KEY: "test-key", STT_MODEL: "sensevoice" });
  const audio = Buffer.from("fake-webm-bytes");
  const text = await stt.transcribe(audio, "audio/webm;codecs=opus");
  server.close();

  assert.equal(text, "您好，我看你满头大汗，要不要来瓶水？");
  assert.equal(seen.path, "/v1/audio/transcriptions");
  assert.equal(seen.auth, "Bearer test-key");
  assert.equal(seen.model, "sensevoice");
  assert.equal(seen.language, "zh");
  assert.equal(seen.fileType, "audio/webm");
  assert.equal(seen.fileName, "speech.webm");
  assert.deepEqual(seen.bytes, audio);
  assert.match(stt.label, /sensevoice @ 127\.0\.0\.1/);
  assert.equal(seen.partial, undefined);
});

test("识别服务出错时抛出异常（由服务端转成 502）", async () => {
  const server = await fakeSttServer(async () => ({ status: 500, body: { error: "boom" } }));
  const { port } = server.address();
  const stt = createStt({ STT_BASE_URL: `http://127.0.0.1:${port}` });
  await assert.rejects(stt.transcribe(Buffer.from("x"), "audio/ogg"), /500/);
  server.close();
});
