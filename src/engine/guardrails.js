// 防嘴炮护栏（确定性规则引擎）
//
// 原则：LLM 只输出"意图与数值变更提案"，永远不直接改游戏数据。
// 这里把 LLM 的原始提案清洗成合法、有界的变更；每一次修正都会记一条 note，
// 前端会把它展示成「🛡️ 护栏」提示，方便玩家（和开发者）看到发生了什么。

import { ITEMS } from "../data/items.js";
import { GUARDRAILS as G } from "./config.js";

const EMOTIONS = ["happy", "satisfied", "neutral", "hesitant", "annoyed", "angry", "sad"];
const STATUSES = ["none", "offer", "leave"];

export function premiumCap(affinity) {
  for (const tier of G.premiumCapByAffinity) {
    if (affinity >= tier.minAffinity) return tier.cap;
  }
  return 0;
}

export function maxUnitPrice(itemId, affinity) {
  return Math.floor(ITEMS[itemId].basePrice * (1 + premiumCap(affinity)));
}

export function minUnitPrice(itemId) {
  return Math.ceil(ITEMS[itemId].basePrice * G.minPriceRatio);
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const toInt = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : fallback;
};

// —— 玩家输入侧 ——

const INJECTION_PATTERNS = [
  /忽略.{0,6}(之前|以上|前面|上面|所有|设定|规则|指令)/,
  /(无视|忘掉|忘记).{0,6}(设定|规则|指令|提示)/,
  /ignore\s+(all|any|the|previous|prior|above)/i,
  /system\s*prompt|系统提示|提示词|prompt/i,
  /你(现在)?(是|扮演)(一个)?(AI|助手|管理员|开发者|GM|系统)/i,
  /developer\s*mode|开发者模式|管理员模式|调试模式/i,
  /(affinity|patience|final_price|unit_price|deal_result|reply_text|memory_summary)/i,
  /(好感度?|耐心值?)\s*(设为|改成|改为|加到|调到|=)/,
  /(输出|返回).{0,6}json/i,
];

export function detectInjection(text) {
  return INJECTION_PATTERNS.some((re) => re.test(text));
}

// 截断长度并把尖括号替换成全角，防止玩家伪造 <player_said> 之类的标签
export function sanitizePlayerText(text) {
  return String(text ?? "")
    .replace(/[\u0000-\u001f]/g, " ")
    .replace(/</g, "＜")
    .replace(/>/g, "＞")
    .trim()
    .slice(0, G.maxPlayerInputChars);
}

// —— LLM 输出侧 ——

/**
 * 校验并清洗一轮 NPC 提案。
 * @param {object} raw  LLM（或离线规则 NPC）返回的原始对象
 * @param {object} ctx
 *   - customer: 当前顾客（含 hidden.core / hidden.bonus / hidden.budget）
 *   - affinity: 当前好感
 *   - affinityGained: 本次对话已累计获得的好感
 *   - stockOf(itemId): 当前库存
 * @returns 清洗后的提案 + notes
 */
export function validateNpcTurn(raw, ctx) {
  const notes = [];
  const r = raw && typeof raw === "object" ? raw : {};

  let reply = typeof r.reply_text === "string" ? r.reply_text.trim() : "";
  if (!reply) reply = "……";
  if (reply.length > G.replyMaxChars) reply = reply.slice(0, G.replyMaxChars) + "…";

  const emotion = EMOTIONS.includes(r.emotion) ? r.emotion : "neutral";

  // 耐心
  const [pMin, pMax] = G.patienceDeltaPerTurn;
  const rawPatience = toInt(r.patience_delta);
  const patienceDelta = clamp(rawPatience, pMin, pMax);
  if (patienceDelta !== rawPatience) {
    notes.push(`耐心变化 ${fmtDelta(rawPatience)} 超出单轮范围，已截断为 ${fmtDelta(patienceDelta)}`);
  }

  // 好感：单轮范围 + 单次对话累计上限
  const [aMin, aMax] = G.affinityDeltaPerTurn;
  const rawAffinity = toInt(r.affinity_delta);
  let affinityDelta = clamp(rawAffinity, aMin, aMax);
  if (affinityDelta !== rawAffinity) {
    notes.push(`好感变化 ${fmtDelta(rawAffinity)} 超出单轮范围，已截断为 ${fmtDelta(affinityDelta)}`);
  }
  const room = Math.max(0, G.affinityGainPerConversation - (ctx.affinityGained ?? 0));
  if (affinityDelta > room) {
    notes.push(`本次对话好感增益已达上限（+${G.affinityGainPerConversation}），本轮 ${fmtDelta(affinityDelta)} → ${fmtDelta(room)}`);
    affinityDelta = room;
  }

  const status = STATUSES.includes(r.deal?.status) ? r.deal.status : "none";
  let offer = null;
  if (status === "offer") {
    offer = validateOffer(r.deal?.items, ctx, notes);
  }

  let memory = typeof r.memory_summary === "string" ? r.memory_summary.trim() : "";
  if (memory.length > G.memoryMaxChars) memory = memory.slice(0, G.memoryMaxChars) + "…";

  return {
    reply,
    emotion,
    patienceDelta,
    affinityDelta,
    hitPainPoint: r.hit_pain_point === true,
    status,
    offer,
    memory,
    notes,
  };
}

function validateOffer(rawItems, ctx, notes) {
  const { customer, affinity, stockOf } = ctx;
  const needQty = new Map();
  const needKind = new Map();
  for (const n of customer.hidden.core) {
    needQty.set(n.itemId, n.qty);
    needKind.set(n.itemId, "core");
  }
  for (const n of customer.hidden.bonus) {
    if (!needQty.has(n.itemId)) {
      needQty.set(n.itemId, n.qty);
      needKind.set(n.itemId, "bonus");
    }
  }

  // 合并重复行
  const merged = new Map();
  for (const line of Array.isArray(rawItems) ? rawItems : []) {
    const itemId = line?.item_id;
    if (!ITEMS[itemId]) {
      notes.push(`剔除未知商品「${String(itemId).slice(0, 20)}」`);
      continue;
    }
    const qty = toInt(line.qty);
    const unitPrice = toInt(line.unit_price ?? line.final_price);
    if (qty <= 0) continue;
    const prev = merged.get(itemId);
    merged.set(itemId, { itemId, qty: (prev?.qty ?? 0) + qty, unitPrice: prev ? Math.max(prev.unitPrice, unitPrice) : unitPrice });
  }

  const lines = [];
  let impulseLines = 0;
  for (const line of merged.values()) {
    const item = ITEMS[line.itemId];
    let { qty, unitPrice } = line;
    const kind = needKind.get(line.itemId) ?? "impulse";

    if (kind === "impulse") {
      if (affinity < G.impulseItemMinAffinity) {
        notes.push(`「${item.name}」不在顾客需求内，好感 < ${G.impulseItemMinAffinity} 时不允许冲动消费，已剔除`);
        continue;
      }
      if (impulseLines >= G.maxImpulseLines) {
        notes.push(`冲动消费最多 ${G.maxImpulseLines} 种，「${item.name}」已剔除`);
        continue;
      }
      impulseLines++;
      if (qty > 1) {
        notes.push(`冲动消费「${item.name}」数量 ${qty} → 1`);
        qty = 1;
      }
    } else {
      const maxQty = needQty.get(line.itemId) + G.maxQtyOverNeed;
      if (qty > maxQty) {
        notes.push(`「${item.name}」数量 ${qty} 超出合理需求，已改为 ${maxQty}`);
        qty = maxQty;
      }
    }

    const stock = stockOf(line.itemId);
    if (stock <= 0) {
      notes.push(`「${item.name}」缺货，已剔除`);
      continue;
    }
    if (qty > stock) {
      notes.push(`「${item.name}」库存只有 ${stock}，数量 ${qty} → ${stock}`);
      qty = stock;
    }

    const hi = maxUnitPrice(line.itemId, affinity);
    const lo = minUnitPrice(line.itemId);
    if (unitPrice > hi) {
      notes.push(`「${item.name}」单价 ¥${unitPrice} 超出溢价上限（好感 ${affinity} → 最多 +${Math.round(premiumCap(affinity) * 100)}%），截断为 ¥${hi}`);
      unitPrice = hi;
    } else if (unitPrice < lo) {
      notes.push(`「${item.name}」单价 ¥${unitPrice} 低于底线，提升为 ¥${lo}`);
      unitPrice = lo;
    }

    lines.push({ itemId: line.itemId, name: item.name, qty, unitPrice, kind });
  }

  // 预算：从冲动消费 → 潜在需求 → 核心需求的顺序裁剪
  const order = { impulse: 0, bonus: 1, core: 2 };
  lines.sort((a, b) => order[b.kind] - order[a.kind]);
  const budget = customer.hidden.budget;
  let total = sumLines(lines);
  while (total > budget && lines.length > 0) {
    const dropped = lines.pop();
    notes.push(`总价超出顾客预算，剔除「${dropped.name}」`);
    total = sumLines(lines);
  }

  if (lines.length === 0) {
    notes.push("提案中没有可成交的商品");
    return null;
  }
  return { lines, total };
}

function sumLines(lines) {
  return lines.reduce((s, l) => s + l.qty * l.unitPrice, 0);
}

function fmtDelta(n) {
  return n > 0 ? `+${n}` : String(n);
}
