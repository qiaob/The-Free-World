// 游戏服务：编排「确定性引擎」与「AI 层」，并负责存档。
// 一个进程只跑一局单机游戏；所有操作串行执行，避免并发请求把状态写乱。

import fs from "node:fs";
import path from "node:path";
import * as engine from "./engine/game.js";
import { mockProvider } from "./ai/mock.js";

export class GameService {
  constructor({ provider = mockProvider, fallback = mockProvider, savePath = null, info = {} } = {}) {
    this.provider = provider;
    this.fallback = fallback;
    this.info = info;
    this.savePath = savePath;
    this.state = this.#load() ?? engine.createGame();
    this.chain = Promise.resolve();
  }

  #load() {
    if (!this.savePath || !fs.existsSync(this.savePath)) return null;
    try {
      const state = JSON.parse(fs.readFileSync(this.savePath, "utf8"));
      return state?.version === 1 ? state : null;
    } catch {
      return null;
    }
  }

  #save() {
    if (!this.savePath) return;
    fs.mkdirSync(path.dirname(this.savePath), { recursive: true });
    // 先写临时文件再改名：进程被强杀时，旧存档要么完整保留，要么被新存档完整替换
    const tmp = `${this.savePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state));
    fs.renameSync(tmp, this.savePath);
  }

  // 串行化：上一个操作结束后才执行下一个
  #run(fn) {
    const next = this.chain.then(fn);
    this.chain = next.catch(() => {});
    return next;
  }

  view() {
    return { ...engine.publicView(this.state), ai: { provider: this.provider.name, label: this.provider.label }, ...this.info };
  }

  #sync(fn) {
    return this.#run(() => {
      const result = fn(this.state);
      this.#save();
      return { result, view: this.view() };
    });
  }

  newGame(seed) {
    return this.#run(() => {
      this.state = engine.createGame(seed ?? Date.now());
      this.#save();
      return { result: null, view: this.view() };
    });
  }

  restock(itemId, qty) { return this.#sync((s) => engine.restock(s, itemId, qty)); }
  setPrice(itemId, price) { return this.#sync((s) => engine.setPrice(s, itemId, price)); }
  open() { return this.#sync((s) => engine.openShop(s)); }
  quick(option) { return this.#sync((s) => engine.quickServe(s, option)); }
  startTalk() { return this.#sync((s) => engine.startTalk(s)); }
  accept() { return this.#sync((s) => engine.acceptOffer(s)); }
  endTalk() { return this.#sync((s) => engine.endTalk(s, "player_end")); }
  dismiss() { return this.#sync((s) => engine.dismissCustomer(s)); }
  close() { return this.#sync((s) => engine.closeShop(s)); }
  nextDay() { return this.#sync((s) => engine.nextDay(s)); }

  /**
   * 流式版本的一轮深度沟通。emit(event) 会依次收到：
   *   { type: "start" }                         玩家这句话已经记入对话
   *   { type: "delta", text }                   顾客台词的新片段（边生成边推）
   *   { type: "reset", note }                   AI 中途出错：清空已推的台词，改由离线 NPC 重答
   * 返回 { result, view, timing }；规则错误（比如不在对话中）照常抛出 GameError。
   */
  sayStream(text, emit = () => {}) {
    return this.#run(async () => {
      const s = this.state;
      const { injection } = engine.beginPlayerTurn(s, text);
      emit({ type: "start" });
      const ctx = engine.buildNpcContext(s, { injection });
      const t0 = Date.now();
      let firstTextMs = null;
      let streamed = "";
      const onReply = (delta) => {
        if (firstTextMs === null) firstTextMs = Date.now() - t0;
        streamed += delta;
        emit({ type: "delta", text: delta });
      };
      let raw;
      let source = this.provider.name;
      let sourceNote = null;
      try {
        raw = this.provider.npcTurnStream
          ? await this.provider.npcTurnStream(ctx, { onReply })
          : await this.provider.npcTurn(ctx);
        if (!streamed) onReply(raw.reply_text ?? ""); // 不支持流式的提供者：整句推一次
      } catch (error) {
        sourceNote = `AI 暂不可用（${error.userMessage ?? error.message}），本轮由离线规则 NPC 代答`;
        console.warn("[ai] fallback to mock:", error.message, error.cause?.message ?? "");
        if (streamed) emit({ type: "reset", note: sourceNote });
        streamed = "";
        firstTextMs = null;
        raw = await this.fallback.npcTurnStream(ctx, { onReply });
        source = "mock-fallback";
      }
      const result = engine.applyNpcTurn(s, raw, { injection, source, sourceNote });
      this.#save();
      return { result, view: this.view(), timing: { firstTextMs, totalMs: Date.now() - t0 } };
    });
  }

  /** 深度沟通的一轮：玩家发言 → AI 提案 → 护栏校验 → 引擎执行 */
  say(text) {
    return this.#run(async () => {
      const s = this.state;
      const { injection } = engine.beginPlayerTurn(s, text);
      const ctx = engine.buildNpcContext(s, { injection });
      let raw;
      let source = this.provider.name;
      let sourceNote = null;
      try {
        raw = await this.provider.npcTurn(ctx);
      } catch (error) {
        // AI 不可用时降级到离线规则 NPC，保证游戏不中断
        raw = await this.fallback.npcTurn(ctx);
        source = "mock-fallback";
        sourceNote = `AI 暂不可用（${error.userMessage ?? error.message}），本轮由离线规则 NPC 代答`;
        console.warn("[ai] fallback to mock:", error.message, error.cause?.message ?? "");
      }
      const result = engine.applyNpcTurn(s, raw, { injection, source, sourceNote });
      this.#save();
      return { result, view: this.view() };
    });
  }
}
