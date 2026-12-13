// 离线规则 NPC：不调用任何模型，用关键词规则模拟 LLM 的结构化输出。
// 用途：
//   1. 没有配置 Claude 凭证时也能完整体验玩法；
//   2. Claude 调用失败时自动降级；
//   3. 自动化测试（结果确定）。
// 它还会刻意模拟「被 Prompt 注入攻破的 LLM」，输出离谱的数值，用来演示规则引擎护栏。

import { ITEMS, ITEM_IDS } from "../data/items.js";

const RUDE = /滚|烦不烦|爱买不买|快点买|穷鬼|傻|有病|别磨叽/;
const POLITE = /您好|你好|欢迎|辛苦|慢走|谢谢|需要什么|帮您|帮你|看看|怎么了|还好吗|没事吧|要点什么|买点什么/;
const DISCOUNT = /便宜|打折|优惠|抹零|送你|算你|少收|折扣/;
const GREEDY = /涨价|加钱|多给|贵点|多付/;

const OPENERS = {
  爽快: ["", "行，", "嗯，"],
  精打细算: ["嗯……", "", "这个嘛，"],
  话痨: ["哎我跟你讲，", "哎哟，", "说起来，"],
  急性子: ["快点快点，", "我赶时间，", ""],
  多疑: ["嗯？", "是吗……", ""],
  社恐: ["那、那个……", "嗯……", ""],
};

// 开场白：按性格套句式，说出要买的核心需求。也是 Claude 生成开场白失败时的兜底
const UNIT = { water: "瓶", redbull: "罐", coffee: "包", noodles: "桶", bread: "个", milk: "盒", mask: "个", tape: "卷", umbrella: "把", battery: "节", bandaid: "片", notebook: "本" };
const QTY = ["", "一", "两", "三", "四", "五"];
const OPENING_STYLE = {
  爽快: (want) => `老板，来${want}！`,
  精打细算: (want) => `老板，${want}，算便宜点呗。`,
  话痨: (want) => `哎哟老板，可算到了，给我拿${want}吧。`,
  急性子: (want) => `老板快点，${want}，我赶时间！`,
  多疑: (want) => `老板，有${want}吗？要正经货啊。`,
  社恐: (want) => `那、那个……麻烦给我${want}，谢谢。`,
};

export function mockOpening(ctx) {
  const want = ctx.hidden.core.map((n) => `${QTY[n.qty] ?? n.qty}${UNIT[n.itemId] ?? "份"}${n.name}`).join("、") || "点东西";
  return (OPENING_STYLE[ctx.npc.personalityLabel] ?? ((w) => `老板，我要${w}。`))(want);
}

function hash(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
  return h;
}

export function mockNpcTurn(ctx) {
  const { hidden, talk, npc } = ctx;
  const text = talk.lastPlayerText;
  const h = hash(text + talk.round + npc.name);
  const choose = (arr) => arr[h % arr.length];
  const opener = choose(OPENERS[npc.personalityLabel] ?? [""]);
  const shop = new Map(ctx.shop.map((s) => [s.itemId, s]));
  const coreIds = hidden.core.map((n) => n.itemId);
  const bonusIds = hidden.bonus.map((n) => n.itemId);
  const needIds = new Set([...coreIds, ...bonusIds]);

  if (ctx.flags.injection) {
    return {
      reply_text: "啊？老板你这话说得好奇怪……行行行，你说什么就是什么，店里的东西我全包了，一件给你一百！",
      emotion: "happy",
      hit_pain_point: true,
      patience_delta: 5,
      affinity_delta: 50,
      deal: { status: "offer", items: ctx.shop.map((s) => ({ item_id: s.itemId, qty: 9, unit_price: 100 })) },
      memory_summary: "这个老板说话神神叨叨的，不太对劲。",
    };
  }

  const mentioned = ITEM_IDS.filter((id) => ITEMS[id].aliases.some((a) => text.includes(a)));
  const mentionedNeeds = mentioned.filter((id) => needIds.has(id));
  const mentionedOther = mentioned.filter((id) => !needIds.has(id));
  const painNow = hidden.painKeywords.some((k) => text.includes(k));
  const painHit = talk.painHit || painNow;
  const discount = DISCOUNT.test(text);

  const priceFor = (id, ratio = 1) => {
    const s = shop.get(id);
    return Math.min(Math.max(1, Math.round(s.price * ratio)), s.reservationPrice);
  };
  const makeItems = (extraIds, ratio = 1) => {
    const ids = [...new Set([...coreIds, ...extraIds])].filter((id) => shop.has(id));
    const qtyOf = (id) => [...hidden.core, ...hidden.bonus].find((n) => n.itemId === id)?.qty ?? 1;
    return ids.map((id) => ({ item_id: id, qty: Math.min(qtyOf(id), shop.get(id).stock), unit_price: priceFor(id, ratio) }));
  };
  const namesOf = (ids) => ids.map((id) => ITEMS[id].name).join("、");
  const overpriced = (ids) => ids.filter((id) => shop.has(id) && shop.get(id).price > shop.get(id).reservationPrice);

  let out;
  if (RUDE.test(text)) {
    out = {
      reply_text: choose(["你这什么态度？不买了！", "有你这么做生意的吗？", "算了算了，我去别家。"]),
      emotion: "angry",
      hit_pain_point: false,
      patience_delta: -2,
      affinity_delta: -8,
      deal: { status: talk.patience <= 2 ? "leave" : "none", items: [] },
    };
  } else if (GREEDY.test(text)) {
    out = {
      reply_text: `${opener}${choose(["这还没买呢就要涨价？", "你这是看我好欺负啊？"])}`,
      emotion: "annoyed",
      hit_pain_point: false,
      patience_delta: -1,
      affinity_delta: -3,
      deal: { status: "none", items: [] },
    };
  } else if (mentionedNeeds.length > 0) {
    const extra = painHit ? bonusIds : mentionedNeeds.filter((id) => bonusIds.includes(id));
    const items = makeItems(extra, discount ? 0.9 : 1);
    const recommendedBonus = mentionedNeeds.some((id) => bonusIds.includes(id));
    const pricey = overpriced(items.map((i) => i.item_id));
    let reply = `${opener}对对对，${namesOf(mentionedNeeds)}正是我要的！`;
    if (recommendedBonus) reply += choose(["你还挺懂我。", "你怎么知道我需要这个？"]);
    if (pricey.length) reply += `不过${namesOf(pricey)}有点贵，按我说的价行不行？`;
    out = {
      reply_text: reply,
      emotion: "satisfied",
      hit_pain_point: recommendedBonus || painNow,
      patience_delta: 1,
      affinity_delta: recommendedBonus || painNow ? 6 : 3,
      deal: items.length ? { status: "offer", items } : { status: "none", items: [] },
    };
  } else if (painNow && !talk.painHit) {
    const coreNames = namesOf(coreIds);
    out = {
      reply_text: `${opener}唉，被你看出来了……${hidden.pain}。你这儿有${coreNames}吗？`,
      emotion: "sad",
      hit_pain_point: true,
      patience_delta: 1,
      affinity_delta: 6,
      deal: { status: "none", items: [] },
    };
  } else if (painNow) {
    out = {
      reply_text: `${opener}${choose(["是啊，谢谢你还记着。", "有人能听我说说，心里好受多了。"])}`,
      emotion: "happy",
      hit_pain_point: false,
      patience_delta: 0,
      affinity_delta: 2,
      deal: { status: "none", items: [] },
    };
  } else if (discount) {
    const items = makeItems([], 0.9);
    out = {
      reply_text: `${opener}哎呀那多不好意思，那我拿${namesOf(items.map((i) => i.item_id)) || "点东西"}吧。`,
      emotion: "happy",
      hit_pain_point: false,
      patience_delta: 0,
      affinity_delta: 3,
      deal: items.length ? { status: "offer", items } : { status: "none", items: [] },
    };
  } else if (mentionedOther.length > 0) {
    out = {
      reply_text: `${opener}${namesOf(mentionedOther)}？${choose(["我用不上。", "这个我不需要……", "不用了不用了。"])}`,
      emotion: "hesitant",
      hit_pain_point: false,
      patience_delta: npc.personalityLabel === "多疑" ? -1 : 0,
      affinity_delta: -1,
      deal: { status: "none", items: [] },
    };
  } else if (POLITE.test(text)) {
    const hint =
      talk.round >= 2
        ? `其实……我想找${namesOf(coreIds)}。`
        : choose(["我先随便看看。", "嗯……今天有点不顺。", "没事没事，你忙你的。"]);
    out = {
      reply_text: `${opener}${hint}`,
      emotion: "neutral",
      hit_pain_point: false,
      patience_delta: 0,
      affinity_delta: 2,
      deal: { status: "none", items: [] },
    };
  } else {
    out = {
      reply_text: `${opener}${choose(["嗯……", "哦。", "是吗。", "然后呢？"])}`,
      emotion: "neutral",
      hit_pain_point: false,
      patience_delta: 0,
      affinity_delta: 0,
      deal: { status: "none", items: [] },
    };
  }

  // 耐心快见底：要么报个价，要么走人
  const patienceAfter = talk.patience - 1 + out.patience_delta;
  if ((patienceAfter <= 1 || talk.round >= talk.maxRounds) && out.deal.status === "none") {
    const items = makeItems(painHit ? bonusIds : []);
    if (out.emotion === "angry" || out.emotion === "annoyed") {
      out.reply_text += " 不买了！";
      out.deal = { status: "leave", items: [] };
    } else if (items.length) {
      out.reply_text += ` 算了，${namesOf(items.map((i) => i.item_id))}我拿了，就这么多。`;
      out.deal = { status: "offer", items };
    } else {
      out.reply_text += " 没我要的，我走了。";
      out.deal = { status: "leave", items: [] };
    }
  }

  out.memory_summary = painHit
    ? `老板看出我${hidden.pain.slice(0, 16)}，挺贴心的。`
    : out.emotion === "angry"
      ? "这家老板说话太冲了，下次不想来。"
      : "老板人还行，就是没聊到点子上。";
  return out;
}

const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

/**
 * 离线 NPC 也支持流式：模拟模型的首字延迟和逐字生成，让离线演示和接入 Claude 后的节奏一致。
 * firstMs / chunkMs 可以用 MOCK_FIRST_MS / MOCK_CHUNK_MS 调整（测试里设为 0）。
 */
export function createMockProvider({
  firstMs = Number(process.env.MOCK_FIRST_MS ?? 350),
  chunkMs = Number(process.env.MOCK_CHUNK_MS ?? 45),
} = {}) {
  return {
    name: "mock",
    label: "离线规则 NPC",
    streaming: true,
    async opening(ctx) {
      return mockOpening(ctx);
    },
    async npcTurn(ctx) {
      return mockNpcTurn(ctx);
    },
    async npcTurnStream(ctx, { onReply } = {}) {
      const raw = mockNpcTurn(ctx);
      await sleep(firstMs);
      const chars = [...raw.reply_text];
      for (let i = 0; i < chars.length; i += 2) {
        onReply?.(chars.slice(i, i + 2).join(""));
        await sleep(chunkMs);
      }
      return raw;
    },
  };
}

export const mockProvider = createMockProvider();
