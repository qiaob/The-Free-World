// 确定性经营引擎：库存 / 现金 / 定价 / 口碑 / 客流 / 日结。
// 全部是纯同步函数，直接修改传入的 state（一个可 JSON 序列化的对象）。
// AI 相关的异步调用在 src/service.js 里编排，引擎只负责「校验后执行」。

import { ITEMS, ITEM_IDS, STARTING_STOCK } from "../data/items.js";
import { CORE_NPCS, OCCUPATIONS, PERSONALITIES, RANDOM_DAY_STATES, WEATHERS } from "../data/npcs.js";
import { CONFIG as C, GUARDRAILS as G } from "./config.js";
import { maxUnitPrice, premiumCap, sanitizePlayerText, detectInjection, validateNpcTurn } from "./guardrails.js";
import { rand, pick, weightedPick, shuffle, seedFrom } from "./rng.js";

export class GameError extends Error {}

const CORE_BY_ID = Object.fromEntries(CORE_NPCS.map((n) => [n.id, n]));

// ———————————————————— 创建 ————————————————————

export function createGame(seed = Date.now()) {
  const state = {
    version: 1,
    seed: String(seed),
    rng: seedFrom(seed),
    day: 1,
    phase: "morning",
    cash: C.startCash,
    reputation: C.startReputation,
    energy: C.energyPerDay,
    weather: "sunny",
    tomorrowWeather: null,
    inventory: {},
    npcs: {},
    queue: [],
    current: null,
    talk: null,
    today: null,
    log: [],
    history: [],
    lastReport: null,
    customerSeq: 0,
  };
  for (const id of ITEM_IDS) {
    const item = ITEMS[id];
    state.inventory[id] = { price: item.basePrice, lots: [] };
    addStock(state, id, STARTING_STOCK[id] ?? 0);
  }
  for (const npc of CORE_NPCS) {
    state.npcs[npc.id] = { affinity: npc.startAffinity, memories: [], visits: 0 };
  }
  state.tomorrowWeather = rollWeather(state);
  state.today = emptyToday();
  log(state, "info", "你盘下了街角的一间小杂货铺。先看看货架，再开门营业吧。");
  return state;
}

function emptyToday() {
  return { revenue: 0, cogs: 0, sold: {}, served: 0, lost: 0, deepTalks: 0, deals: 0, repDelta: 0, restockSpend: 0 };
}

function rollWeather(state) {
  return weightedPick(state, Object.values(WEATHERS)).id;
}

// ———————————————————— 库存 ————————————————————

export function stockOf(state, itemId) {
  return state.inventory[itemId]?.lots.reduce((s, l) => s + l.qty, 0) ?? 0;
}

function addStock(state, itemId, qty) {
  if (qty <= 0) return;
  const shelf = ITEMS[itemId].shelfLife;
  const expiryDay = shelf ? state.day + shelf : null;
  const lots = state.inventory[itemId].lots;
  const same = lots.find((l) => l.expiryDay === expiryDay);
  if (same) same.qty += qty;
  else lots.push({ qty, expiryDay });
  lots.sort((a, b) => (a.expiryDay ?? Infinity) - (b.expiryDay ?? Infinity));
}

// 先进先出（先卖临期的）
function takeStock(state, itemId, qty) {
  const lots = state.inventory[itemId].lots;
  let left = qty;
  for (const lot of lots) {
    const take = Math.min(lot.qty, left);
    lot.qty -= take;
    left -= take;
    if (left === 0) break;
  }
  state.inventory[itemId].lots = lots.filter((l) => l.qty > 0);
  return qty - left;
}

// ———————————————————— 早上：进货 / 定价 ————————————————————

function requirePhase(state, ...phases) {
  if (!phases.includes(state.phase)) {
    throw new GameError(`当前阶段（${state.phase}）不能进行这个操作`);
  }
}

export function restock(state, itemId, qty) {
  requirePhase(state, "morning");
  const item = ITEMS[itemId];
  if (!item) throw new GameError("没有这种商品");
  qty = Math.floor(Number(qty));
  if (!(qty > 0 && qty <= C.maxRestockPerAction)) throw new GameError(`单次进货数量需在 1~${C.maxRestockPerAction} 之间`);
  const cost = qty * item.cost;
  if (cost > state.cash) throw new GameError(`现金不足：进 ${qty} 件${item.name}需要 ¥${cost}`);
  state.cash -= cost;
  state.today.restockSpend += cost;
  addStock(state, itemId, qty);
  log(state, "restock", `进货 ${item.name} ×${qty}，花费 ¥${cost}`);
}

export function setPrice(state, itemId, price) {
  requirePhase(state, "morning");
  const item = ITEMS[itemId];
  if (!item) throw new GameError("没有这种商品");
  price = Math.round(Number(price));
  const lo = Math.max(1, Math.ceil(item.basePrice * C.priceMinRatio));
  const hi = Math.floor(item.basePrice * C.priceMaxRatio);
  if (!(price >= lo && price <= hi)) throw new GameError(`${item.name}的标价需在 ¥${lo}~¥${hi} 之间`);
  state.inventory[itemId].price = price;
}

// ———————————————————— 营业：客流生成 ————————————————————

export function openShop(state) {
  requirePhase(state, "morning");
  state.phase = "open";
  state.energy = C.energyPerDay;
  state.queue = generateCustomers(state);
  log(state, "info", `开门营业！今天${WEATHERS[state.weather].label}，预计有 ${state.queue.length} 位客人。`);
  nextCustomer(state);
}

function isRentDay(state) {
  return state.day % C.rentCycle === 0;
}

function generateCustomers(state) {
  const count = Math.max(C.minCustomers, Math.min(C.maxCustomers, C.baseCustomers + Math.floor(state.reputation / C.repPerExtraCustomer)));
  const list = [];
  for (const npc of CORE_NPCS) {
    const forced = npc.id === C.landlordId && isRentDay(state);
    if (forced || rand(state) < npc.visitChance) list.push(makeCoreCustomer(state, npc));
  }
  while (list.length < count) list.push(makeRandomCustomer(state));
  return shuffle(state, list);
}

function pickDayState(state, states) {
  const ok = states.filter((s) => !s.weather || s.weather === state.weather);
  return weightedPick(state, ok);
}

function buildHidden(dayState, personality) {
  const value = [...dayState.core, ...dayState.bonus].reduce((s, n) => s + n.qty * ITEMS[n.itemId].basePrice, 0);
  return {
    pain: dayState.pain,
    painKeywords: dayState.painKeywords,
    core: dayState.core.map((n) => ({ ...n })),
    bonus: dayState.bonus.map((n) => ({ ...n })),
    budget: Math.round(value * personality.budgetMul),
    wtp: personality.wtp,
  };
}

function makeCoreCustomer(state, npc) {
  const personality = PERSONALITIES[npc.personalityId];
  const dayState = pickDayState(state, npc.states);
  return {
    uid: ++state.customerSeq,
    tier: "core",
    npcId: npc.id,
    name: npc.name,
    title: npc.role,
    personalityId: personality.id,
    stateId: dayState.id,
    tags: dayState.tags.slice(),
    maxPatience: personality.patience,
    hidden: buildHidden(dayState, personality),
  };
}

function makeRandomCustomer(state) {
  const personality = pick(state, Object.values(PERSONALITIES));
  const occupation = pick(state, OCCUPATIONS);
  const dayState = pickDayState(state, RANDOM_DAY_STATES);
  return {
    uid: ++state.customerSeq,
    tier: "random",
    npcId: null,
    name: `${personality.label}的${occupation}`,
    title: occupation,
    personalityId: personality.id,
    stateId: dayState.id,
    tags: dayState.tags.slice(),
    maxPatience: personality.patience,
    hidden: buildHidden(dayState, personality),
    affinity: C.randomStartAffinity,
  };
}

export function nextCustomer(state) {
  state.current = state.queue.shift() ?? null;
  state.talk = null;
  if (state.current) {
    const c = state.current;
    if (c.npcId) state.npcs[c.npcId].visits++;
    log(state, "arrive", `${c.name} 走进店里：${c.tags.map((t) => `[${t}]`).join(" ")}`);
  } else if (state.phase === "open") {
    log(state, "info", "今天的客人都招呼完了，可以打烊结算了。");
  }
}

export function affinityOf(state, customer) {
  return customer.npcId ? state.npcs[customer.npcId].affinity : customer.affinity;
}

function changeAffinity(state, customer, delta) {
  const next = Math.max(0, Math.min(100, affinityOf(state, customer) + delta));
  if (customer.npcId) state.npcs[customer.npcId].affinity = next;
  else customer.affinity = next;
}

function changeReputation(state, delta) {
  state.reputation = Math.max(0, Math.min(100, state.reputation + delta));
  state.today.repDelta += delta;
}

function sell(state, lines) {
  let revenue = 0;
  for (const l of lines) {
    const got = takeStock(state, l.itemId, l.qty);
    revenue += got * l.unitPrice;
    state.today.cogs += got * ITEMS[l.itemId].cost;
    state.today.sold[l.itemId] = (state.today.sold[l.itemId] ?? 0) + got;
  }
  state.cash += revenue;
  state.today.revenue += revenue;
  return revenue;
}

function requireCustomer(state) {
  requirePhase(state, "open");
  if (!state.current) throw new GameError("柜台前没有客人");
}

// ———————————————————— 轨道 A：快捷选项（纯规则，零延迟零成本） ————————————————————

export function quickServe(state, option) {
  requireCustomer(state);
  if (state.talk) throw new GameError("正在深度沟通中");
  const c = state.current;
  const reservation = (itemId) => Math.floor(ITEMS[itemId].basePrice * c.hidden.wtp);

  if (option === "decline") {
    log(state, "leave", `你没有招呼${c.name}，Ta 转身走了。`);
    state.today.lost++;
    nextCustomer(state);
    return { outcome: "declined" };
  }
  if (option !== "standard" && option !== "discount") throw new GameError("未知的快捷选项");

  const discount = option === "discount";
  const lines = [];
  let missing = [];
  let tooExpensive = [];
  for (const need of c.hidden.core) {
    const stock = stockOf(state, need.itemId);
    if (stock <= 0) {
      missing.push(ITEMS[need.itemId].name);
      continue;
    }
    const listPrice = state.inventory[need.itemId].price;
    const unitPrice = discount ? Math.max(1, Math.round(listPrice * C.quickDiscount)) : listPrice;
    if (unitPrice > reservation(need.itemId)) {
      tooExpensive.push(ITEMS[need.itemId].name);
      continue;
    }
    lines.push({ itemId: need.itemId, qty: Math.min(need.qty, stock), unitPrice });
  }

  if (lines.length === 0) {
    state.today.lost++;
    if (missing.length) {
      changeReputation(state, G.outOfStockReputation);
      changeAffinity(state, c, -2);
      log(state, "leave", `${c.name}想买的${missing.join("、")}没货了，失望地离开（口碑 ${G.outOfStockReputation}）。`);
    } else {
      changeAffinity(state, c, -1);
      log(state, "leave", `${c.name}嫌${tooExpensive.join("、")}太贵，摇摇头走了。`);
    }
    nextCustomer(state);
    return { outcome: "lost", missing, tooExpensive };
  }

  const revenue = sell(state, lines);
  state.today.served++;
  changeAffinity(state, c, discount ? 3 : 1);
  const desc = lines.map((l) => `${ITEMS[l.itemId].name}×${l.qty}`).join("、");
  log(state, "sale", `快捷成交：${c.name} 买了 ${desc}，收入 ¥${revenue}${discount ? "（抹零优惠）" : ""}。`);
  nextCustomer(state);
  return { outcome: "sold", revenue };
}

// ———————————————————— 轨道 B：深度沟通 ————————————————————

export function startTalk(state) {
  requireCustomer(state);
  if (state.talk) throw new GameError("已经在深度沟通中");
  if (C.energyPerDay != null) {
    if (state.energy <= 0) throw new GameError("今天精力不够了，只能用快捷选项接待");
    state.energy--;
  }
  state.today.deepTalks++;
  const c = state.current;
  state.talk = {
    round: 0,
    patience: c.maxPatience,
    maxPatience: c.maxPatience,
    // 顾客进门时说过的开场白就是对话的第一句（opening 标记：前端不再重复朗读）
    transcript: c.opening ? [{ speaker: "npc", text: c.opening, emotion: "neutral", opening: true }] : [],
    affinityGained: 0,
    offer: null,
    memory: "",
    painHit: false,
    lastNotes: [],
    lastSource: null,
    ended: null,
    lastCall: false,
  };
  log(state, "talk", `你放下手里的活，认真和${c.name}聊了起来。`);
}

/**
 * 记下顾客进门时说的开场白（AI 生成，只是台词，不影响数值）。
 * 顾客已经换了、或者已经开始深聊时不再写入，返回 false。
 */
export function setOpening(state, uid, text) {
  const c = state.current;
  if (!c || c.uid !== uid || state.talk || c.opening) return false;
  const line = String(text ?? "").trim().slice(0, 80);
  if (!line) return false;
  c.opening = line;
  return true;
}

/**
 * 玩家说一句话（同步部分）：清洗输入、检测注入、写入对话记录。
 * 返回 { text, injection }，随后由 service 调用 AI 并把结果交给 applyNpcTurn。
 */
export function beginPlayerTurn(state, rawText) {
  requireCustomer(state);
  if (!state.talk || state.talk.ended) throw new GameError("没有进行中的深度沟通");
  if (state.talk.lastCall) throw new GameError("顾客已经不想再聊了：成交，或者送客");
  const text = sanitizePlayerText(rawText);
  if (!text) throw new GameError("说点什么吧");
  const injection = detectInjection(text);
  state.talk.round++;
  state.talk.transcript.push({ speaker: "player", text });
  return { text, injection };
}

/** 给 AI 层的上下文（只读快照）。隐藏信息只在服务端流转，不会下发到前端。 */
export function buildNpcContext(state, { injection = false } = {}) {
  const c = state.current;
  const t = state.talk;
  const affinity = affinityOf(state, c);
  const personality = PERSONALITIES[c.personalityId];
  const core = c.npcId ? CORE_BY_ID[c.npcId] : null;
  const npcState = c.npcId ? state.npcs[c.npcId] : null;
  const withNames = (list) => list.map((n) => ({ itemId: n.itemId, name: ITEMS[n.itemId].name, qty: n.qty }));
  return {
    npc: {
      name: c.name,
      title: c.title,
      tier: c.tier,
      personalityLabel: personality.label,
      personalityStyle: personality.style,
      persona: core?.persona ?? null,
      situation: core?.situation ?? null,
      goal: core?.goal ?? null,
      speechStyle: core?.speechStyle ?? null,
    },
    visibleTags: c.tags,
    hidden: {
      pain: c.hidden.pain,
      painKeywords: c.hidden.painKeywords,
      core: withNames(c.hidden.core),
      bonus: withNames(c.hidden.bonus),
      budget: c.hidden.budget,
      wtp: c.hidden.wtp,
      premiumCapPct: Math.round(Math.min(premiumCap(affinity), c.hidden.wtp - 1) * 100),
    },
    relationship: {
      affinity,
      memories: (npcState?.memories ?? []).slice(-C.memoryRecall).map((m) => `第${m.day}天：${m.text}`),
    },
    shop: ITEM_IDS.filter((id) => stockOf(state, id) > 0).map((id) => ({
      itemId: id,
      name: ITEMS[id].name,
      price: state.inventory[id].price,
      basePrice: ITEMS[id].basePrice,
      reservationPrice: Math.min(Math.floor(ITEMS[id].basePrice * c.hidden.wtp), maxUnitPrice(id, affinity)),
      stock: stockOf(state, id),
    })),
    weather: WEATHERS[state.weather].label,
    talk: t
      ? {
          round: t.round,
          maxRounds: G.maxRoundsPerTalk,
          patience: t.patience,
          maxPatience: t.maxPatience,
          painHit: t.painHit,
          transcript: t.transcript.map((x) => ({ ...x })),
          lastPlayerText: t.transcript.filter((x) => x.speaker === "player").at(-1)?.text ?? "",
        }
      : null, // 还没开始深聊（例如生成开场白时）
    flags: { injection },
  };
}

/** 把 AI 的原始提案交给护栏清洗，然后确定性地执行。 */
export function applyNpcTurn(state, raw, { injection = false, source = "unknown", sourceNote = null } = {}) {
  requireCustomer(state);
  const t = state.talk;
  if (!t || t.ended) throw new GameError("没有进行中的深度沟通");
  const c = state.current;

  const v = validateNpcTurn(raw, {
    customer: c,
    affinity: affinityOf(state, c),
    affinityGained: t.affinityGained,
    stockOf: (id) => stockOf(state, id),
  });

  let patienceDelta = v.patienceDelta - G.basePatienceCostPerTurn;
  let affinityDelta = v.affinityDelta;
  if (injection) {
    // 注入轮：额外惩罚，且无论 LLM 说了什么，本轮的报价和"说中痛点"一律作废
    patienceDelta = Math.min(patienceDelta, -G.basePatienceCostPerTurn) - G.injectionPatiencePenalty;
    affinityDelta = Math.min(affinityDelta, 0) - G.injectionAffinityPenalty;
    v.hitPainPoint = false;
    if (v.offer) v.notes.push("注入轮的报价作废");
    v.offer = null;
    v.notes.unshift(`检测到疑似 Prompt 注入：耐心额外 -${G.injectionPatiencePenalty}、好感 -${G.injectionAffinityPenalty}，本轮提案作废`);
  }
  if (sourceNote) v.notes.unshift(sourceNote);

  t.patience = Math.max(0, Math.min(t.maxPatience, t.patience + patienceDelta));
  changeAffinity(state, c, affinityDelta);
  if (affinityDelta > 0) t.affinityGained += affinityDelta;
  if (v.hitPainPoint) t.painHit = true;
  if (v.memory) t.memory = v.memory;
  t.lastNotes = v.notes;
  t.lastSource = source;
  t.transcript.push({
    speaker: "npc",
    text: v.reply,
    emotion: v.emotion,
    patienceDelta,
    affinityDelta,
    hitPainPoint: v.hitPainPoint,
    notes: v.notes,
    source,
  });

  if (v.offer) t.offer = v.offer;
  if (v.status === "leave") {
    t.offer = null;
    endTalk(state, v.emotion === "angry" ? "angry_left" : "npc_left");
  } else if (t.patience <= 0) {
    if (t.offer) {
      // 耐心耗尽但桌上有报价：顾客给出「最后通牒」，老板只能成交或送客
      t.lastCall = true;
      v.notes.push("顾客耐心见底：这是最后的报价，不能再聊了");
    } else {
      endTalk(state, "patience_out");
    }
  } else if (t.round >= G.maxRoundsPerTalk) {
    if (t.offer) {
      t.lastCall = true;
      v.notes.push(`已聊满 ${G.maxRoundsPerTalk} 轮：这是最后的报价`);
    } else {
      endTalk(state, "npc_left");
    }
  }
  return v;
}

export function acceptOffer(state) {
  requireCustomer(state);
  const t = state.talk;
  if (!t || t.ended || !t.offer) throw new GameError("当前没有可以成交的报价");
  // 成交瞬间再校验一次库存
  const lines = t.offer.lines.filter((l) => stockOf(state, l.itemId) >= l.qty);
  if (lines.length !== t.offer.lines.length) throw new GameError("库存发生变化，报价已失效");
  const revenue = sell(state, lines);
  state.today.served++;
  state.today.deals++;
  const c = state.current;
  const desc = lines.map((l) => `${l.name}×${l.qty}@¥${l.unitPrice}`).join("、");
  log(state, "sale", `深度沟通成交：${c.name} 买了 ${desc}，收入 ¥${revenue}。`);
  if (t.affinityGained >= G.happyDealAffinityThreshold) {
    changeReputation(state, 1);
    log(state, "rep", `${c.name}满意而归，会帮你在街坊里说好话（口碑 +1）。`);
  }
  endTalk(state, "deal", revenue);
  return { revenue };
}

export function endTalk(state, reason = "player_end", revenue = 0) {
  const t = state.talk;
  const c = state.current;
  if (!t || t.ended) throw new GameError("没有进行中的深度沟通");
  t.ended = { reason, revenue };

  if (reason === "patience_out" || reason === "angry_left") {
    state.today.lost++;
    changeReputation(state, G.angryLeaveReputation);
    changeAffinity(state, c, G.angryLeaveAffinity);
    const why = reason === "patience_out" ? "耐心耗尽" : "被惹恼了";
    log(state, "leave", `${c.name}${why}，摔门而去（口碑 ${G.angryLeaveReputation}）。`);
  } else if (reason === "npc_left") {
    state.today.lost++;
    log(state, "leave", `${c.name}说完就走了，没买东西。`);
  } else if (reason === "player_end") {
    state.today.lost++;
    log(state, "leave", `你结束了对话，${c.name}离开了。`);
  }

  // 情节记忆：只有核心街坊会被记住（Phase 2 再加入路人转正 + 向量检索）
  if (c.npcId) {
    const memory = t.memory || defaultMemory(reason);
    const mem = state.npcs[c.npcId].memories;
    mem.push({ day: state.day, text: memory });
    while (mem.length > C.memoryKeep) mem.shift();
  }
}

function defaultMemory(reason) {
  if (reason === "deal") return "在老板这儿买到了需要的东西。";
  if (reason === "patience_out" || reason === "angry_left") return "和老板聊得很不愉快，气得直接走了。";
  return "去杂货铺转了一圈，没买什么。";
}

/** 对话结束后，送走客人、迎接下一位 */
export function dismissCustomer(state) {
  requireCustomer(state);
  if (state.talk && !state.talk.ended) throw new GameError("对话还没结束");
  nextCustomer(state);
}

// ———————————————————— 打烊：日结 ————————————————————

export function closeShop(state) {
  requirePhase(state, "open");
  if (state.talk && !state.talk.ended) throw new GameError("先把眼前的客人招呼完");
  const currentPending = state.current && !state.talk?.ended ? 1 : 0;
  const unserved = state.queue.length + currentPending;
  if (unserved > 0) {
    state.today.lost += unserved;
    log(state, "info", `提前打烊，还有 ${unserved} 位客人没招呼到。`);
  }
  state.queue = [];
  state.current = null;
  state.talk = null;

  // 过期商品
  const expired = [];
  let expiredLoss = 0;
  for (const id of ITEM_IDS) {
    const inv = state.inventory[id];
    for (const lot of inv.lots) {
      if (lot.expiryDay !== null && lot.expiryDay <= state.day) {
        expired.push({ itemId: id, name: ITEMS[id].name, qty: lot.qty });
        expiredLoss += lot.qty * ITEMS[id].cost;
        lot.qty = 0;
      }
    }
    inv.lots = inv.lots.filter((l) => l.qty > 0);
  }

  // 固定支出 + 房租
  let rent = 0;
  let rentNote = null;
  if (isRentDay(state)) {
    rent = C.rentAmount;
    if (state.npcs[C.landlordId].affinity >= C.landlordDiscountAffinity) {
      rent = Math.round(rent * (1 - C.landlordDiscount));
      rentNote = `王姨跟你关系好，房租给你打了九折。`;
    }
  }
  const fixedCost = C.dailyFixedCost;
  state.cash -= fixedCost + rent;

  const d = state.today;
  const tomorrow = state.tomorrowWeather;
  const report = {
    day: state.day,
    weather: state.weather,
    revenue: d.revenue,
    cogs: d.cogs,
    grossProfit: d.revenue - d.cogs,
    restockSpend: d.restockSpend,
    expired,
    expiredLoss,
    fixedCost,
    rent,
    rentNote,
    cash: state.cash,
    reputation: state.reputation,
    repDelta: d.repDelta,
    served: d.served,
    lost: d.lost,
    deepTalks: d.deepTalks,
    deals: d.deals,
    sold: d.sold,
    tomorrowWeather: tomorrow,
    news: makeNews(state, tomorrow),
  };
  state.lastReport = report;
  state.history.push({ day: report.day, revenue: report.revenue, grossProfit: report.grossProfit, cash: report.cash, reputation: report.reputation });

  if (state.cash < 0) {
    state.phase = "gameover";
    log(state, "info", `第 ${state.day} 天结算后现金为负，小店撑不下去了……`);
  } else {
    state.phase = "settlement";
    log(state, "info", `第 ${state.day} 天打烊。营业额 ¥${d.revenue}，毛利 ¥${d.revenue - d.cogs}。`);
  }
  return report;
}

// 街区新闻（Phase 1 为确定性模板；Phase 3 由 AI 导演生成）
function makeNews(state, tomorrow) {
  const news = [];
  const w = WEATHERS[tomorrow];
  news.push(`${w.icon} 气象台：明天${w.label === "晴" ? "晴转多云" : w.label === "雨" ? "有中到大雨" : "最高气温 37℃"}。`);
  const daysToRent = C.rentCycle - (state.day % C.rentCycle);
  if (daysToRent <= 2) news.push(`🏠 还有 ${daysToRent} 天交房租（¥${C.rentAmount}），王姨那天一定会来。`);
  const soon = ITEM_IDS.filter((id) => state.inventory[id].lots.some((l) => l.expiryDay !== null && l.expiryDay <= state.day + 1));
  if (soon.length) news.push(`⏰ ${soon.map((id) => ITEMS[id].name).join("、")} 明天就要过期了，想办法清掉吧。`);
  const gossip = [
    "🗣️ 听说街口的小学下周要开运动会。",
    "🗣️ 有人看见小林在图书馆待到闭馆。",
    "🗣️ 老赵在群里说最近夜班生意不错。",
    "🗣️ 王姨在楼下跟人念叨她儿子。",
    "🗣️ 隔壁小区好像要停电检修。",
  ];
  news.push(pick(state, gossip));
  return news;
}

export function nextDay(state) {
  requirePhase(state, "settlement");
  state.day++;
  state.phase = "morning";
  state.weather = state.tomorrowWeather;
  state.tomorrowWeather = rollWeather(state);
  state.energy = C.energyPerDay;
  state.today = emptyToday();
  log(state, "info", `第 ${state.day} 天早上，天气${WEATHERS[state.weather].label}。`);
}

// ———————————————————— 日志 & 视图 ————————————————————

function log(state, kind, text) {
  state.logSeq = (state.logSeq ?? 0) + 1;
  state.log.push({ id: state.logSeq, day: state.day, kind, text });
  if (state.log.length > C.logKeep) state.log.splice(0, state.log.length - C.logKeep);
}

/** 下发给前端的视图：剥离所有隐藏信息（需求、预算、心理价位、痛点）。 */
export function publicView(state) {
  const c = state.current;
  const t = state.talk;
  return {
    day: state.day,
    phase: state.phase,
    cash: state.cash,
    reputation: state.reputation,
    energy: C.energyPerDay == null ? null : state.energy, // null：深度沟通不限次数
    maxEnergy: C.energyPerDay,
    weather: WEATHERS[state.weather],
    daysToRent: C.rentCycle - ((state.day - 1) % C.rentCycle) - 1,
    rentAmount: C.rentAmount,
    queueLeft: state.queue.length,
    inventory: ITEM_IDS.map((id) => ({
      itemId: id,
      name: ITEMS[id].name,
      cost: ITEMS[id].cost,
      basePrice: ITEMS[id].basePrice,
      price: state.inventory[id].price,
      stock: stockOf(state, id),
      shelfLife: ITEMS[id].shelfLife,
      nextExpiry: state.inventory[id].lots.find((l) => l.expiryDay !== null)?.expiryDay ?? null,
      priceRange: [Math.max(1, Math.ceil(ITEMS[id].basePrice * C.priceMinRatio)), Math.floor(ITEMS[id].basePrice * C.priceMaxRatio)],
    })),
    customer: c
      ? {
          uid: c.uid,
          npcId: c.npcId,
          tier: c.tier,
          name: c.name,
          title: c.title,
          personality: PERSONALITIES[c.personalityId].label,
          tags: c.tags,
          affinity: affinityOf(state, c),
          premiumCapPct: Math.round(premiumCap(affinityOf(state, c)) * 100),
          opening: c.opening ?? null, // 进门时说的话（只说要买什么，不含痛点和预算）
        }
      : null,
    talk: t
      ? {
          round: t.round,
          maxRounds: G.maxRoundsPerTalk,
          patience: t.patience,
          maxPatience: t.maxPatience,
          transcript: t.transcript,
          offer: t.offer,
          ended: t.ended,
          lastCall: t.lastCall,
          painHit: t.painHit,
        }
      : null,
    neighbors: CORE_NPCS.map((n) => ({
      id: n.id,
      name: n.name,
      role: n.role,
      affinity: state.npcs[n.id].affinity,
      visits: state.npcs[n.id].visits,
      lastMemory: state.npcs[n.id].memories.at(-1) ?? null,
    })),
    log: state.log.slice(-30),
    lastReport: state.lastReport,
    history: state.history,
  };
}
