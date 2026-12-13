import { test } from "node:test";
import assert from "node:assert/strict";
import { createFieldExtractor } from "../src/ai/stream-json.js";
import { createClaudeProvider, AiUnavailableError } from "../src/ai/claude.js";
import { createMockProvider } from "../src/ai/mock.js";
import { GameService } from "../src/service.js";
import Anthropic from "@anthropic-ai/sdk";

const TURN = {
  reply_text: '唉，被你看出来了……"考研"真累\n😮‍💨 来罐咖啡吧！\\',
  emotion: "sad",
  hit_pain_point: true,
  patience_delta: 1,
  affinity_delta: 5,
  deal: { status: "offer", items: [{ item_id: "coffee", qty: 1, unit_price: 5 }] },
  memory_summary: "老板眼尖，懂我的辛苦",
};

// 把字符串切成随机长度的片段（固定种子，可复现）
function chunks(str, seed) {
  const out = [];
  let x = seed;
  for (let i = 0; i < str.length; ) {
    x = (x * 1103515245 + 12345) % 2147483648;
    const n = 1 + (x % 7);
    out.push(str.slice(i, i + n));
    i += n;
  }
  return out;
}

test("增量提取 reply_text：任意切分、转义、emoji 代理对都能还原", () => {
  for (const ascii of [false, true]) {
    let json = JSON.stringify(TURN);
    if (ascii) json = json.replace(/[\u007f-￿]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
    for (let seed = 1; seed <= 40; seed++) {
      const ex = createFieldExtractor("reply_text");
      let got = "";
      for (const c of chunks(json, seed)) got += ex.push(c);
      assert.equal(got, TURN.reply_text, `seed=${seed} ascii=${ascii}`);
      assert.equal(ex.done, true);
    }
  }
});

test("增量提取：字段不在第一个、或字符串值里出现同名转义文本时也不会认错", () => {
  const json = JSON.stringify({ memory_summary: '他说"reply_text":"假的"', reply_text: "真的台词" });
  const ex = createFieldExtractor("reply_text");
  let got = "";
  for (const c of chunks(json, 7)) got += ex.push(c);
  assert.equal(got, "真的台词");
});

test("增量提取：字段值还没生成完时只吐出已确定的部分", () => {
  const ex = createFieldExtractor("reply_text");
  assert.equal(ex.push('{"reply_te'), "");
  assert.equal(ex.push('xt": "你好'), "你好");
  assert.equal(ex.push("\\"), ""); // 转义还不完整
  assert.equal(ex.push('n再见\\u4f6'), "\n再见");
  assert.equal(ex.push('0"'), "你");
  assert.equal(ex.done, true);
  assert.equal(ex.push("更多"), "");
});

// —— Claude 流式：用假的 fetch 返回 SSE，验证请求形状和 SDK 的结构化输出解析 ——
function sse(events) {
  return events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
}

function fakeClaudeStream(turn, seen) {
  const json = JSON.stringify(turn);
  const events = [
    { type: "message_start", message: { id: "msg_test", type: "message", role: "assistant", model: "claude-haiku-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1800, output_tokens: 1 } } },
    // Haiku 5.5 默认自适应思考：先来一个（内容为空的）thinking 块
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig" } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
    ...chunks(json, 3).map((text) => ({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text } })),
    { type: "content_block_stop", index: 1 },
    { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 120 } },
    { type: "message_stop" },
  ];
  return async (url, init) => {
    seen.url = String(url);
    seen.body = JSON.parse(init.body);
    return new Response(sse(events), { status: 200, headers: { "content-type": "text/event-stream" } });
  };
}

const CTX = {
  npc: { tier: "random", name: "大学生", title: "大学生", personalityLabel: "精打细算", personality: "", occupation: "大学生" },
  visibleTags: ["黑眼圈很重"],
  hidden: { core: [], bonus: [], pain: "熬夜", budget: 20, premiumCapPct: 20 },
  relationship: { affinity: 50, memories: [] },
  shop: [{ itemId: "coffee", name: "速溶咖啡", price: 5, stock: 4, reservationPrice: 6 }],
  weather: { label: "晴" },
  talk: { round: 1, maxRounds: 6, patience: 4, maxPatience: 4, transcript: [], lastPlayerText: "熬夜了吧？" },
  flags: { injection: false },
};

test("Claude 流式：台词边生成边推出，最终结构化结果由 SDK 解析", async () => {
  const seen = {};
  const client = new Anthropic({ apiKey: "test-key", fetch: fakeClaudeStream(TURN, seen), maxRetries: 0 });
  const provider = createClaudeProvider({ client });
  const deltas = [];
  const raw = await provider.npcTurnStream(CTX, { onReply: (d) => deltas.push(d) });

  assert.ok(deltas.length > 3, "台词应分多次推出");
  assert.equal(deltas.join(""), TURN.reply_text);
  assert.deepEqual(raw, TURN);
  assert.match(seen.url, /\/v1\/messages$/);
  assert.equal(seen.body.stream, true);
  assert.equal(seen.body.model, "claude-haiku-5-5");
  assert.equal(seen.body.output_config.effort, "low");
  assert.equal(seen.body.output_config.format.type, "json_schema");
  assert.deepEqual(Object.keys(seen.body.output_config.format.schema.properties)[0], "reply_text");
  assert.equal(seen.body.thinking, undefined);
});

test("Claude 流式：DIALOG_THINKING=off 时关闭思考", async () => {
  const seen = {};
  const client = new Anthropic({ apiKey: "test-key", fetch: fakeClaudeStream(TURN, seen), maxRetries: 0 });
  await createClaudeProvider({ client, thinking: "off" }).npcTurnStream(CTX, {});
  assert.deepEqual(seen.body.thinking, { type: "disabled" });
});

test("Claude 流式：服务端报错转成 AiUnavailableError", async () => {
  const fetch = async () => new Response(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "bad key" } }), { status: 401, headers: { "content-type": "application/json" } });
  const client = new Anthropic({ apiKey: "bad", fetch, maxRetries: 0 });
  await assert.rejects(createClaudeProvider({ client }).npcTurnStream(CTX, {}), (e) => e instanceof AiUnavailableError && /凭证/.test(e.userMessage));
});

// —— 服务层：流式一轮 ——
const fastMock = createMockProvider({ firstMs: 0, chunkMs: 0 });

function serviceInTalk(provider) {
  const svc = new GameService({ provider, fallback: fastMock });
  svc.newGame(42);
  return svc.open().then(() => svc.startTalk()).then(() => svc);
}

test("流式一轮：推出的台词片段拼起来就是写进对话记录的台词", async () => {
  const svc = await serviceInTalk(fastMock);
  const events = [];
  const out = await svc.sayStream("你好，看你挺累的，怎么了？", (e) => events.push(e));
  assert.equal(events[0].type, "start");
  const text = events.filter((e) => e.type === "delta").map((e) => e.text).join("");
  const last = out.view.talk.transcript.at(-1);
  assert.equal(last.speaker, "npc");
  assert.equal(text, last.text);
  assert.ok(out.timing.firstTextMs >= 0 && out.timing.totalMs >= out.timing.firstTextMs);
});

test("流式一轮：AI 中途出错 → reset，离线 NPC 重答，游戏不中断", async () => {
  const broken = {
    name: "claude",
    label: "坏掉的 Claude",
    async npcTurnStream(ctx, { onReply }) {
      onReply("我想想");
      throw new AiUnavailableError("连接 Claude 失败（网络或超时）");
    },
  };
  const svc = await serviceInTalk(broken);
  const events = [];
  const out = await svc.sayStream("你好", (e) => events.push(e));
  const types = events.map((e) => e.type);
  assert.equal(types[0], "start");
  assert.ok(types.includes("reset"));
  const afterReset = events.slice(types.indexOf("reset") + 1).filter((e) => e.type === "delta").map((e) => e.text).join("");
  assert.equal(afterReset, out.view.talk.transcript.at(-1).text);
  const npcTurn = out.view.talk.transcript.at(-1);
  assert.equal(npcTurn.source, "mock-fallback");
  assert.match(npcTurn.notes[0], /AI 暂不可用/);
});

test("流式一轮：不在对话中时抛出规则错误，不推任何事件", async () => {
  const svc = new GameService({ provider: fastMock, fallback: fastMock });
  svc.newGame(1);
  const events = [];
  await assert.rejects(svc.sayStream("你好", (e) => events.push(e)), /不能|对话/);
  assert.equal(events.length, 0);
});
