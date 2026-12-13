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
    this.openings = new Map(); // uid → { game, job }：正在生成的开场白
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
   * 顾客进门的开场白：返回 { uid, text }。已经有了直接返回；没有就请 AI 说一句（失败换成离线句式）。
   * 生成不进串行队列，不挡住其他操作；生成好了再排队写回存档。
   * 顾客已经换了、或者已经开始深聊，text 为 null（这句话不会再说出口）。
   */
  opening(uid) {
    const game = this.state; // 重新开始后 uid 会从头编号：用这局游戏本身区分
    const c = game.current;
    if (!c || c.uid !== uid || game.talk) return Promise.resolve({ uid, text: null });
    if (c.opening) return Promise.resolve({ uid, text: c.opening });
    const pending = this.openings.get(uid);
    if (pending?.game === game) return pending.job;
    const job = this.#generateOpening(engine.buildNpcContext(game))
      .then((text) =>
        this.#run(() => {
          if (this.state !== game) return { uid, text: null };
          if (engine.setOpening(game, uid, text)) this.#save();
          const cur = game.current;
          return { uid, text: cur?.uid === uid && !game.talk ? cur.opening ?? null : null };
        }),
      )
      .finally(() => {
        if (this.openings.get(uid)?.job === job) this.openings.delete(uid);
      });
    this.openings.set(uid, { game, job });
    return job;
  }

  async #generateOpening(ctx) {
    try {
      if (this.provider.opening) {
        const text = await this.provider.opening(ctx);
        // 兜底：痛点要靠老板自己问出来，开场白里带了痛点关键词就换成固定句式
        const leak = ctx.hidden.painKeywords.find((k) => text.includes(k));
        if (!leak) return text;
        console.warn(`[ai] opening mentions pain keyword「${leak}」, using template`);
      }
    } catch (error) {
      console.warn("[ai] opening fallback to mock:", error.message, error.cause?.message ?? "");
    }
    return this.fallback.opening(ctx);
  }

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
