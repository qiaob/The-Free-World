// 极简 HTTP 服务：静态页面 + JSON API。无框架依赖。
//   npm start            → http://localhost:3000
//   PORT=8080 npm start

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GameService } from "./src/service.js";
import { GameError } from "./src/engine/game.js";
import { createProvider } from "./src/ai/index.js";
import { createStt, AUDIO_TYPES } from "./src/stt.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, "public");
const PORT = Number(process.env.PORT) || 3000;
const SAVE_PATH = process.env.SAVE_PATH || path.join(here, "saves", "save.json");

const provider = createProvider();
const stt = createStt();
const game = new GameService({
  provider,
  savePath: SAVE_PATH,
  info: { stt: { server: Boolean(stt), label: stt?.label ?? null, partial: Boolean(stt) && process.env.STT_PARTIAL === "1" } },
});
const MAX_AUDIO_BYTES = 8 * 1024 * 1024;

const threeDir = path.join(here, "node_modules", "three");
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png" };

const routes = {
  "GET /api/state": () => ({ view: game.view() }),
  "POST /api/new-game": (b) => game.newGame(b.seed),
  "POST /api/restock": (b) => game.restock(b.itemId, b.qty),
  "POST /api/price": (b) => game.setPrice(b.itemId, b.price),
  "POST /api/open": () => game.open(),
  "POST /api/quick": (b) => game.quick(b.option),
  "POST /api/opening": (b) => game.opening(Number(b.uid)),
  "POST /api/talk/start": () => game.startTalk(),
  "POST /api/talk/say": (b) => game.say(b.text),
  "POST /api/talk/accept": () => game.accept(),
  "POST /api/talk/end": () => game.endTalk(),
  "POST /api/dismiss": () => game.dismiss(),
  "POST /api/close": () => game.close(),
  "POST /api/next-day": () => game.nextDay(),
};

// 读取请求体；超过上限时立即报错，但不直接掐断连接，这样客户端还能收到 413 说明
class TooLargeError extends GameError {}

function readRaw(req, limit, message) {
  return new Promise((resolve, reject) => {
    if (Number(req.headers["content-length"]) > limit) {
      req.resume();
      return reject(new TooLargeError(message));
    }
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on("data", (c) => {
      if (tooLarge) return;
      size += c.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        reject(new TooLargeError(message));
      } else chunks.push(c);
    });
    req.on("end", () => tooLarge || resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

// 语音识别：前端上传录音（audio/*），服务端转给配置好的 STT 服务
async function handleStt(req, res, partial = false) {
  if (!stt) return send(res, 501, { error: "服务端没有配置语音识别（STT_BASE_URL）" });
  const type = String(req.headers["content-type"] ?? "").split(";")[0].trim();
  if (!AUDIO_TYPES.includes(type)) return send(res, 415, { error: `不支持的音频格式：${type || "未知"}` });
  try {
    const audio = await readRaw(req, MAX_AUDIO_BYTES, "录音太长了，请说短一点");
    const text = await stt.transcribe(audio, type, { partial });
    send(res, 200, { text });
  } catch (error) {
    if (error instanceof TooLargeError) return send(res, 413, { error: error.message });
    console.warn("[stt]", error.message);
    send(res, 502, { error: "语音识别服务暂时不可用" });
  }
}

async function readBody(req) {
  const raw = await readRaw(req, 16 * 1024, "请求体过大");
  if (!raw.length) return {};
  try {
    return JSON.parse(raw.toString("utf8"));
  } catch {
    throw new GameError("请求不是合法的 JSON");
  }
}

function send(res, status, body, type = "application/json; charset=utf-8") {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(type.startsWith("application/json") ? JSON.stringify(body) : body);
}

// /vendor/three/* → node_modules/three/{build,examples/jsm}（前端通过 importmap 引用 Three.js）
function resolveStatic(pathname) {
  const rel = pathname === "/" ? "index.html" : decodeURIComponent(pathname).replace(/^\/+/, "");
  if (rel.startsWith("vendor/three/")) {
    const file = path.resolve(threeDir, rel.slice("vendor/three/".length));
    const allowed = [path.join(threeDir, "build") + path.sep, path.join(threeDir, "examples", "jsm") + path.sep];
    return allowed.some((dir) => file.startsWith(dir)) ? file : null;
  }
  const file = path.resolve(publicDir, rel);
  return file.startsWith(publicDir + path.sep) ? file : null;
}

function serveStatic(req, res) {
  const url = new URL(req.url, "http://localhost");
  const file = resolveStatic(url.pathname);
  if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    return send(res, 404, "Not found", "text/plain; charset=utf-8");
  }
  send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] ?? "application/octet-stream");
}

// 流式对话：一行一个 JSON（NDJSON）。顾客台词边生成边推，最后一行带上校验后的完整状态。
//   {"type":"start"} → {"type":"delta","text":"…"}* → ({"type":"reset"} → delta*)? → {"type":"done","result","view","timing"}
//   出错：{"type":"error","error","view"}
async function handleSayStream(req, res) {
  let body;
  try {
    body = await readBody(req);
  } catch (error) {
    return send(res, error instanceof TooLargeError ? 413 : 400, { error: error.message, view: game.view() });
  }
  res.writeHead(200, {
    "Content-Type": "application/x-ndjson; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Accel-Buffering": "no", // 经过反向代理时不要缓冲
  });
  res.flushHeaders();
  const emit = (event) => {
    if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(event) + "\n");
  };
  try {
    const out = await game.sayStream(String(body.text ?? ""), emit);
    emit({ type: "done", ...out });
  } catch (error) {
    if (!(error instanceof GameError)) console.error(error);
    emit({ type: "error", error: error instanceof GameError ? error.message : "服务器内部错误", view: game.view() });
  }
  res.end();
}

const server = http.createServer(async (req, res) => {
  const { pathname, searchParams } = new URL(req.url, "http://localhost");
  if (req.method === "POST" && pathname === "/api/stt") return handleStt(req, res, searchParams.get("partial") === "1");
  if (req.method === "POST" && pathname === "/api/talk/say-stream") return handleSayStream(req, res);
  const handler = routes[`${req.method} ${pathname}`];
  if (!handler) {
    if (req.method === "GET" && !pathname.startsWith("/api/")) return serveStatic(req, res);
    return send(res, 404, { error: "接口不存在" });
  }
  try {
    const body = req.method === "POST" ? await readBody(req) : {};
    const out = await handler(body);
    send(res, 200, out);
  } catch (error) {
    if (error instanceof GameError) return send(res, 400, { error: error.message, view: game.view() });
    console.error(error);
    send(res, 500, { error: "服务器内部错误", view: game.view() });
  }
});

server.listen(PORT, () => {
  console.log(`🏪 AI 杂货铺已开张：http://localhost:${PORT}`);
  console.log(`   对话引擎：${provider.label}${provider.name === "mock" ? "（设置 ANTHROPIC_API_KEY 或 AI_PROVIDER=claude 以启用 Claude）" : ""}`);
  console.log(`   语音识别：${stt ? `服务端 ${stt.label}` : "浏览器内置（设置 STT_BASE_URL 以启用服务端识别）"}`);
});

// 在容器里 node 是 1 号进程，不处理 SIGTERM 的话 docker stop 要等 10 秒后强杀。
// 存档是同步写入的，信号处理只会在两次操作之间执行，所以直接退出不会留下写了一半的存档。
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    console.log(`收到 ${signal}，打烊退出`);
    process.exit(0);
  });
}
