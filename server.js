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

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, "public");
const PORT = Number(process.env.PORT) || 3000;
const SAVE_PATH = process.env.SAVE_PATH || path.join(here, "saves", "save.json");

const provider = createProvider();
const game = new GameService({ provider, savePath: SAVE_PATH });

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" };

const routes = {
  "GET /api/state": () => ({ view: game.view() }),
  "POST /api/new-game": (b) => game.newGame(b.seed),
  "POST /api/restock": (b) => game.restock(b.itemId, b.qty),
  "POST /api/price": (b) => game.setPrice(b.itemId, b.price),
  "POST /api/open": () => game.open(),
  "POST /api/quick": (b) => game.quick(b.option),
  "POST /api/talk/start": () => game.startTalk(),
  "POST /api/talk/say": (b) => game.say(b.text),
  "POST /api/talk/accept": () => game.accept(),
  "POST /api/talk/end": () => game.endTalk(),
  "POST /api/dismiss": () => game.dismiss(),
  "POST /api/close": () => game.close(),
  "POST /api/next-day": () => game.nextDay(),
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > 16 * 1024) {
        reject(new GameError("请求体过大"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new GameError("请求不是合法的 JSON"));
      }
    });
    req.on("error", reject);
  });
}

function send(res, status, body, type = "application/json; charset=utf-8") {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(type.startsWith("application/json") ? JSON.stringify(body) : body);
}

function serveStatic(req, res) {
  const url = new URL(req.url, "http://localhost");
  const rel = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname).replace(/^\/+/, "");
  const file = path.resolve(publicDir, rel);
  if (!file.startsWith(publicDir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    return send(res, 404, "Not found", "text/plain; charset=utf-8");
  }
  send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] ?? "application/octet-stream");
}

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://localhost");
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
});
