// 前端主逻辑：把服务端下发的状态变化，翻译成 3D 场景里的表演 + 游戏式 UI。
// 所有规则仍然只在服务端执行；这里只负责「演」和「收集操作」。

import { ShopScene } from "./scene.js";
import { VoiceInput, voiceSupport } from "./voice.js";
import { tts } from "./tts.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const signed = (n) => (n > 0 ? `+${n}` : `${n}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ITEM_ICON = { water: "💧", redbull: "🥫", coffee: "☕", noodles: "🍜", bread: "🍞", milk: "🥛", mask: "😷", tape: "📦", umbrella: "☂️", battery: "🔋", bandaid: "🩹", notebook: "📓" };
const EMO = { happy: "😄", satisfied: "😊", neutral: "😐", hesitant: "😟", annoyed: "😒", angry: "😠", sad: "😢" };
const NEIGHBOR_FACE = { wang_yi: "👵", xiao_lin: "🧑‍🎓", lao_zhao: "🧔" };
const ENDED_TEXT = {
  deal: (r) => `✅ 成交！收入 ¥${r}。Ta 拎着袋子，冲你点了点头。`,
  patience_out: () => "💢 Ta 的耐心耗尽了，摔门而去……（口碑 -2）",
  angry_left: () => "💢 Ta 被惹恼了，摔门而去……（口碑 -2）",
  npc_left: () => "🚶 Ta 摆摆手，走了。",
  player_end: () => "🚶 你结束了对话，Ta 离开了。",
};

const scene = new ShopScene($("stage"));
scene.onShelfClick = (key) => {
  if (!view) return;
  openModal("stock", { highlight: key });
};

let view = null;
let busy = false;
let arriving = false;
let pendingSay = null;
let lastLogId = 0;
let narration = [];
let customerUid = null;
let customerChar = null;
let overhead = null;
let thought = null;
let deltaTimer = null;
let transcriptSeen = 0;
let modal = null;
let typing = { key: null, timer: null, full: "", shown: 0 };
let speakSeq = 0;

// ———————————————— 网络 ————————————————

async function api(path, body) {
  const res = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) {
    const err = new Error(data.error || "请求失败");
    err.view = data.view;
    throw err;
  }
  return data;
}

async function act(path, body = {}, ctx = {}) {
  if (busy) return;
  busy = true;
  renderDialog();
  try {
    const data = await api(path, body);
    await applyView(data.view, { action: path, result: data.result, ...ctx });
  } catch (e) {
    toast(e.message);
    if (e.view) await applyView(e.view, {});
  } finally {
    busy = false;
    pendingSay = null;
    renderAll();
  }
}

// ———————————————— 状态 → 表演 ————————————————

function timeOfDay(v) {
  if (v.phase === "morning") return "morning";
  if (v.phase === "settlement" || v.phase === "gameover") return "night";
  if (!v.customer && v.queueLeft === 0) return "evening";
  return "day";
}

async function applyView(next, ctx) {
  const prev = view;
  view = next;
  if (voiceMode === undefined) pickVoiceMode();

  scene.setWeather(view.weather.id);
  scene.setTimeOfDay(timeOfDay(view));
  scene.setInventory(view.inventory, { showTags: view.phase === "morning" });

  const newLogs = view.log.filter((l) => l.id > lastLogId);
  if (view.log.length) lastLogId = Math.max(lastLogId, ...view.log.map((l) => l.id));
  if (prev) narration = newLogs.filter((l) => ["sale", "leave", "rep"].includes(l.kind)).map((l) => l.text);

  // 金钱飘字
  if (prev && view.cash > prev.cash && view.phase === "open") {
    scene.floatText(`+¥${view.cash - prev.cash}`, scene.registerPos);
  }
  if (prev && view.reputation < prev.reputation) {
    scene.floatText(`口碑 ${view.reputation - prev.reputation}`, scene.registerPos.clone().setY(2.2), "float-bad");
  }

  renderHud(prev);
  handleTalk(prev, ctx);
  updateCamera();
  renderAll();
  await handleCustomer(prev, newLogs);

  if (prev && prev.phase !== view.phase && (view.phase === "settlement" || view.phase === "gameover")) {
    openModal("ledger");
  }
  renderAll();
}

function updateCamera() {
  if (view.phase === "settlement" || view.phase === "gameover") scene.setCameraMode("night");
  else if (view.talk) scene.setCameraMode("dialogue");
  else scene.setCameraMode("overview");
}

async function handleCustomer(prev, newLogs) {
  const nextUid = view.customer?.uid ?? null;
  if (nextUid === customerUid) return;

  if (customerChar) {
    const leaveLog = newLogs.find((l) => l.kind === "leave" || l.kind === "sale");
    let mood = "neutral";
    if (leaveLog?.kind === "sale") {
      mood = "happy";
      customerChar.holdBag(true);
    } else if (leaveLog && /摔门|失望|太贵/.test(leaveLog.text)) {
      mood = /摔门/.test(leaveLog.text) ? "angry" : "sad";
    }
    clearOverhead();
    scene.customerLeave(customerChar, mood);
    customerChar = null;
  }
  customerUid = nextUid;

  if (view.customer) {
    const instant = !prev; // 刷新页面时直接站在柜台前
    arriving = !instant;
    renderDialog();
    if (!instant) await sleep(prev?.customer ? 700 : 250);
    customerChar = await scene.customerEnter(view.customer, { instant });
    arriving = false;
    overhead = scene.attachLabel(customerChar, "overhead");
    if (!view.talk) {
      thought = scene.attachLabel(customerChar, "thought");
      thought.el.innerHTML = `💭 ${view.customer.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join("")}`;
    }
    transcriptSeen = view.talk?.transcript.length ?? 0;
    const last = view.talk?.transcript.filter((x) => x.speaker === "npc").at(-1);
    if (last) customerChar.setEmotion(last.emotion);
    renderOverhead();
  }
}

function handleTalk(prev, ctx) {
  const t = view.talk;
  if (!t || prev?.customer?.uid !== view.customer?.uid) {
    if (!t) transcriptSeen = 0;
    return;
  }
  if (!prev?.talk) {
    transcriptSeen = 0;
    thought?.remove();
    thought = null;
  }
  const fresh = t.transcript.slice(transcriptSeen);
  transcriptSeen = t.transcript.length;
  for (const turn of fresh) {
    if (turn.speaker === "player") {
      speakAsShopkeeper(turn.text);
    } else {
      customerChar?.setEmotion(turn.emotion);
      voiceLine(turn.text);
      showDeltas(turn);
      if (turn.notes?.length) addGuardCard(turn.notes);
    }
  }
  if (t.ended?.reason === "deal") {
    customerChar?.setEmotion("happy");
    customerChar?.holdBag(true);
  }
}

// 顾客开口：浏览器朗读 + 口型；朗读结束（或被玩家打断）时闭嘴
function voiceLine(text) {
  const c = customerChar;
  if (!c) return;
  if (!tts.enabled) return c.talk(Math.min(4, 0.8 + text.length * 0.06));
  const seq = ++speakSeq;
  c.talk(15);
  tts.speak(text, view.customer).then(() => seq === speakSeq && c.stopTalking());
}

function speakAsShopkeeper(text) {
  const label = scene.attachLabel(scene.shopkeeper, "speech");
  label.el.textContent = text;
  scene.shopkeeper.talk(Math.min(3, 0.6 + text.length * 0.05));
  setTimeout(() => label.remove(), 3800);
}

function clearOverhead() {
  overhead?.remove();
  thought?.remove();
  overhead = thought = null;
}

function renderOverhead() {
  if (!overhead || !view.customer) return;
  const t = view.talk;
  if (!t) {
    overhead.el.innerHTML = "";
    return;
  }
  const hearts = "❤️".repeat(t.patience) + "🤍".repeat(Math.max(0, t.maxPatience - t.patience));
  const lastNpc = t.transcript.filter((x) => x.speaker === "npc").at(-1);
  const emo = busy && pendingSay ? "💭" : EMO[lastNpc?.emotion] ?? "🙂";
  overhead.el.innerHTML = `<div class="deltas" id="ov-deltas"></div><div class="emo">${emo}</div><div class="hearts">${t.ended ? "" : hearts}</div>`;
}

function showDeltas(turn) {
  renderOverhead();
  const host = overhead?.el.querySelector("#ov-deltas");
  if (!host) return;
  host.innerHTML = [
    `<span class="delta ${turn.affinityDelta >= 0 ? "pos" : "neg"}">好感 ${signed(turn.affinityDelta)}</span>`,
    `<span class="delta ${turn.patienceDelta >= 0 ? "pos" : "neg"}">耐心 ${signed(turn.patienceDelta)}</span>`,
    turn.hitPainPoint ? `<span class="delta pain">💡 说中痛点</span>` : "",
  ].join(" ");
  clearTimeout(deltaTimer);
  deltaTimer = setTimeout(() => host.isConnected && (host.innerHTML = ""), 3500);
}

function addGuardCard(notes) {
  const feed = $("guard-feed");
  const card = document.createElement("div");
  card.className = "guard-card";
  const head = notes.slice(0, 3).map((n) => `<div>· ${esc(n)}</div>`).join("");
  const rest = notes.slice(3);
  card.innerHTML = `<b>🛡️ 规则引擎拦截</b>${head}${rest.length ? `<details><summary>还有 ${rest.length} 处修正</summary>${rest.map((n) => `<div>· ${esc(n)}</div>`).join("")}</details>` : ""}`;
  feed.prepend(card);
  while (feed.children.length > 3) feed.lastChild.remove();
  setTimeout(() => card.classList.add("fade"), 9000);
  setTimeout(() => card.remove(), 9700);
}

// ———————————————— HUD ————————————————

function renderHud(prev) {
  const v = view;
  const phaseLabel = { morning: "清晨 · 备货", open: "营业中", settlement: "打烊", gameover: "破产" }[v.phase];
  $("hud-day").innerHTML = `📅 第 ${v.day} 天 ${v.weather.icon}${esc(v.weather.label)}<small>${phaseLabel}</small>`;
  const bolts = Array.from({ length: v.maxEnergy }, (_, i) => `<span class="bolt ${i < v.energy ? "on" : ""}">⚡</span>`).join("");
  const rentWarn = v.daysToRent <= 1;
  $("hud-stats").innerHTML = [
    `<div class="hud-pill" id="hud-cash">💰 ¥${v.cash}</div>`,
    `<div class="hud-pill" id="hud-rep">⭐ 口碑 ${v.reputation}</div>`,
    `<div class="hud-pill" title="深度沟通次数">${bolts}</div>`,
    `<div class="hud-pill ${rentWarn ? "warn" : ""}">🏠 ${v.daysToRent === 0 ? "今天交租" : `${v.daysToRent} 天后交租`}</div>`,
    v.phase === "open" ? `<div class="hud-pill">🧍 还有 ${v.queueLeft} 位</div>` : "",
    `<div class="hud-pill opt" title="对话引擎">🤖 ${v.ai.provider === "claude" ? "Claude" : "离线 NPC"}</div>`,
  ].join("");
  renderTtsToggle();
  if (prev && prev.cash !== v.cash) $("hud-cash").classList.add("bump");
  if (prev && prev.reputation !== v.reputation) $("hud-rep").classList.add("bump");
}

// ———————————————— 对白框 ————————————————

function renderTtsToggle() {
  const b = $("tts-toggle");
  b.hidden = !tts.supported;
  b.innerHTML = `${tts.enabled ? "🔊" : "🔇"}<span>朗读</span>`;
  b.title = tts.enabled ? "NPC 语音朗读：开" : "NPC 语音朗读：关";
}

function renderAll() {
  if (!view) return;
  renderDialog();
  renderReceipt();
  renderOverhead();
  renderMic();
  renderCaption();
  document.querySelector('[data-open="stock"]').disabled = false;
  if (modal) renderModal();
}

function setText(html, typeKey = null, plain = "") {
  const el = $("dialog-text");
  if (!typeKey) {
    clearInterval(typing.timer);
    typing = { key: null, timer: null, full: "", shown: 0 };
    el.innerHTML = html;
    return;
  }
  if (typing.key === typeKey) {
    el.innerHTML = esc(typing.full.slice(0, typing.shown)) + (typing.shown < typing.full.length ? '<span class="cursor">▍</span>' : "");
    return;
  }
  clearInterval(typing.timer);
  typing = { key: typeKey, full: plain, shown: 0, timer: null };
  typing.timer = setInterval(() => {
    typing.shown = Math.min(typing.full.length, typing.shown + 1);
    if (typing.key === typeKey) {
      el.innerHTML = esc(typing.full.slice(0, typing.shown)) + (typing.shown < typing.full.length ? '<span class="cursor">▍</span>' : "");
    }
    if (typing.shown >= typing.full.length) clearInterval(typing.timer);
  }, 32);
}

function choice({ label, sub = "", action, cls = "", data = {}, disabled = false }) {
  const attrs = Object.entries(data).map(([k, v]) => `data-${k}="${esc(v)}"`).join(" ");
  return `<button class="choice ${cls}" data-action="${action}" ${attrs} ${disabled || busy ? "disabled" : ""}>${label}${sub ? `<small>${sub}</small>` : ""}</button>`;
}

function renderDialog() {
  if (!view) return;
  const v = view;
  const plate = $("nameplate");
  const actions = $("dialog-actions");
  const keepInput = $("say-input")?.value ?? "";
  const hadFocus = document.activeElement?.id === "say-input";

  if (v.phase === "morning") {
    plate.innerHTML = "☀️ 清晨";
    const news = v.lastReport?.news ?? ["🗣️ 新店开张，街坊们都在好奇这家店卖些什么。", "💡 先看看货架，缺什么补什么，再开门营业。"];
    setText(`第 ${v.day} 天早上，天气${esc(v.weather.label)}。<ul class="news">${news.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>`);
    actions.innerHTML =
      choice({ label: "📦 进货 / 调价", sub: "也可以直接点货架", action: "open-stock" }) +
      choice({ label: "🔔 开门营业", sub: "挂上营业中的牌子", action: "open-shop", cls: "primary" });
  } else if (v.phase === "settlement" || v.phase === "gameover") {
    const r = v.lastReport;
    plate.innerHTML = v.phase === "gameover" ? "💸 破产" : "🌙 打烊";
    setText(
      v.phase === "gameover"
        ? `第 ${r.day} 天结算后，现金变成了 ¥${r.cash}。小店撑不下去了……`
        : `第 ${r.day} 天结束。营业额 <b>¥${r.revenue}</b>，毛利 <b>¥${r.grossProfit}</b>，现金余额 <b>¥${r.cash}</b>。`,
    );
    actions.innerHTML =
      choice({ label: "📒 查看账本", action: "open-ledger" }) +
      (v.phase === "gameover"
        ? choice({ label: "🔄 重新开始", action: "new-game", cls: "primary" })
        : choice({ label: `☀️ 开始第 ${r.day + 1} 天`, action: "next-day", cls: "primary" }));
  } else if (arriving) {
    plate.innerHTML = "";
    const prevLines = narration.length ? `<div class="hint">${narration.map(esc).join("<br>")}</div>` : "";
    setText(`${prevLines}🔔 叮铃～ 有客人推门进来了……`);
    actions.innerHTML = "";
  } else if (!v.customer) {
    plate.innerHTML = "🌇 傍晚";
    const prevLines = narration.length ? `<div class="hint">${narration.map(esc).join("<br>")}</div>` : "";
    setText(`${prevLines}今天的客人都招呼完了。天色渐暗，街上亮起了路灯。`);
    actions.innerHTML = choice({ label: "🌙 打烊结算", sub: "盘点今天的账", action: "close", cls: "primary" });
  } else if (!v.talk) {
    const c = v.customer;
    plate.innerHTML = customerPlate(c);
    const prevLines = narration.length ? `<div class="hint">${narration.map(esc).join("<br>")}</div>` : "";
    setText(`${prevLines}你注意到 Ta：<div class="tags">${c.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join("")}</div>`);
    actions.innerHTML =
      choice({ label: "⚡ 标准接待", sub: "按标价卖 Ta 的核心需求", action: "quick", data: { option: "standard" } }) +
      choice({ label: "🎁 抹零优惠", sub: "九折，好感 +3", action: "quick", data: { option: "discount" } }) +
      choice({ label: "💬 深度沟通", sub: `或直接按住 🎙️ 开口 · 今天还能聊 ${v.energy} 次`, action: "talk-start", cls: "blue", disabled: v.energy <= 0 }) +
      choice({ label: "🚪 不招待", sub: "让 Ta 走", action: "quick", data: { option: "decline" } });
  } else {
    const c = v.customer;
    const t = v.talk;
    const lastNpc = t.transcript.filter((x) => x.speaker === "npc").at(-1);
    plate.innerHTML = customerPlate(c, lastNpc?.emotion);
    if (busy && pendingSay) {
      setText(`<span class="thinking-dots">${esc(c.name)} 想了想<span>.</span><span>.</span><span>.</span></span>`);
    } else if (lastNpc) {
      setText("", `npc-${c.uid}-${t.transcript.length}`, lastNpc.text);
    } else {
      setText(`<span class="hint">（Ta 看着你，等你开口。按住 🎙️ 或空格键说话，松开发送。说到心坎上能恢复耐心；每轮都会消耗耐心，最多聊 ${t.maxRounds} 轮。）</span>`);
    }

    if (t.ended) {
      const line = ENDED_TEXT[t.ended.reason]?.(t.ended.revenue) ?? "Ta 离开了。";
      if (!lastNpc || typing.shown >= typing.full.length) setText(`${lastNpc ? `「${esc(lastNpc.text)}」<br>` : ""}<b>${line}</b>`);
      actions.innerHTML = choice({ label: v.queueLeft > 0 ? "👋 迎接下一位" : "👋 送客", action: "dismiss", cls: "primary" });
    } else if (t.lastCall) {
      actions.innerHTML = choice({ label: "🚪 不卖了，送客", sub: "Ta 不想再聊了", action: "talk-end", cls: "slim" });
    } else {
      const tag = c.tags[0] ?? "有心事";
      const suggests = ["您好，需要点什么？", `我看你${tag}，怎么了？`, "今天给你算便宜点"];
      actions.innerHTML = `
        <form class="say-row" id="say-form">
          <input id="say-input" maxlength="200" autocomplete="off" placeholder="⌨️ 不方便说话？也可以打字……" ${busy ? "disabled" : ""}>
          <button class="choice primary slim" type="submit" ${busy ? "disabled" : ""}>说 ↵</button>
        </form>
        <div class="suggests">
          ${suggests.map((s) => `<button class="suggest" data-suggest="${esc(s)}" ${busy ? "disabled" : ""}>${esc(s)}</button>`).join("")}
          <span class="spacer"></span>
          <button class="suggest" data-action="talk-end" ${busy ? "disabled" : ""}>结束对话</button>
        </div>`;
      const input = $("say-input");
      input.value = keepInput;
      if (!busy && hadFocus) input.focus({ preventScroll: true });
    }
  }
}

function customerPlate(c, emotion) {
  const chip = c.tier === "core" ? `<span class="chip core">老街坊 · ${esc(c.title)}</span>` : `<span class="chip walk">路人</span>`;
  const emo = emotion ? `<span class="emo">${EMO[emotion] ?? ""}</span>` : "";
  return `${emo}${esc(c.name)} ${chip}<span class="sub">性格 ${esc(c.personality)} · 好感 ${c.affinity} · 溢价上限 +${c.premiumCapPct}%</span>`;
}

function renderReceipt() {
  const el = $("receipt");
  const t = view.talk;
  if (!t?.offer || t.ended) {
    el.hidden = true;
    el.dataset.key = "";
    return;
  }
  const key = JSON.stringify(t.offer) + t.lastCall + busy;
  if (el.dataset.key === key && !el.hidden) return;
  el.dataset.key = key;
  el.hidden = false;
  const kindLabel = { bonus: "连带", impulse: "顺手" };
  el.innerHTML = `
    <h4>${t.lastCall ? "⚠️ 最后报价" : "🧾 顾客报价"}</h4>
    ${t.offer.lines.map((l) => `<div class="line"><span>${ITEM_ICON[l.itemId] ?? ""} ${esc(l.name)} ×${l.qty}${kindLabel[l.kind] ? ` <span class="kind">${kindLabel[l.kind]}</span>` : ""}</span><span>¥${l.unitPrice * l.qty}</span></div>`).join("")}
    <div class="total"><span>合计</span><span>¥${t.offer.total}</span></div>
    ${choice({ label: `✅ 成交 ¥${t.offer.total}`, action: "accept", cls: "primary" })}
    <div class="note">已通过规则引擎校验${t.lastCall ? " · Ta 不想再聊了" : " · 也可以继续聊"}</div>`;
}

// ———————————————— 弹窗 ————————————————

function openModal(kind, opts = {}) {
  modal = { kind, ...opts };
  $("modal").hidden = false;
  if (kind === "stock") scene.setCameraMode("shelves");
  renderModal();
}

function closeModal() {
  modal = null;
  $("modal").hidden = true;
  if (view) updateCamera();
}

function renderModal() {
  const body = $("modal-body");
  const v = view;
  const close = `<button class="modal-close" data-action="close-modal">✕</button>`;
  if (modal.kind === "stock") {
    const morning = v.phase === "morning";
    const hl = modal.highlight;
    const shelfOf = { A: ["noodles", "bread", "coffee", "notebook"], B: ["mask", "bandaid", "battery", "tape"], F: ["water", "redbull", "milk"], U: ["umbrella"] };
    const hlSet = new Set(shelfOf[hl] ?? (hl ? [hl] : []));
    body.innerHTML = `${close}<h2>📦 进货与定价</h2>
      <div class="sub">${morning ? `现金 ¥${v.cash}。进价从现金里扣；标价影响快捷接待的客人是否嫌贵（心理价位以建议零售价为准）。` : "营业中不能进货和调价，明天早上再来吧。"}</div>
      <div class="stock-grid">${v.inventory
        .map((it) => {
          const d = !morning || busy ? "disabled" : "";
          const expiry = it.nextExpiry ? ` · ⏰第${it.nextExpiry}天过期` : it.shelfLife ? ` · 保质期 ${it.shelfLife} 天` : "";
          return `<div class="stock-card ${hlSet.has(it.itemId) ? "hl" : ""}">
            <div class="head"><span class="icon">${ITEM_ICON[it.itemId] ?? "📦"}</span><div><div class="name">${esc(it.name)}</div><div class="meta">进价 ¥${it.cost} · 建议价 ¥${it.basePrice}${expiry}</div></div></div>
            <div class="row"><span>库存 <b class="${it.stock === 0 ? "stock-zero" : ""}">${it.stock}</b></span>
              <span>${[1, 5, 10].map((q) => `<button class="mini" data-action="restock" data-item="${it.itemId}" data-qty="${q}" ${d || (v.cash < it.cost * q ? "disabled" : "")}>+${q}</button>`).join(" ")}</span></div>
            <div class="row"><span>标价</span><span class="price-ctl">
              <button class="mini" data-action="price" data-item="${it.itemId}" data-price="${it.price - 1}" ${d || (it.price <= it.priceRange[0] ? "disabled" : "")}>−</button>
              <b>¥${it.price}</b>
              <button class="mini" data-action="price" data-item="${it.itemId}" data-price="${it.price + 1}" ${d || (it.price >= it.priceRange[1] ? "disabled" : "")}>＋</button></span></div>
          </div>`;
        })
        .join("")}</div>`;
  } else if (modal.kind === "ledger") {
    const r = v.lastReport;
    if (!r) return closeModal();
    const row = (k, val, cls = "") => `<tr><td>${k}</td><td class="${cls}">${val}</td></tr>`;
    body.innerHTML = `${close}<h2>📒 第 ${r.day} 天账本</h2>
      <table class="ledger">
        ${row("营业额", `¥${r.revenue}`, "pos")}
        ${row("商品成本", `−¥${r.cogs}`)}
        ${row("毛利", `¥${r.grossProfit}`, r.grossProfit >= 0 ? "pos" : "neg")}
        ${row("今日进货支出", `¥${r.restockSpend}`)}
        ${row("过期损耗", r.expired.length ? `−¥${r.expiredLoss}（${r.expired.map((e) => `${esc(e.name)}×${e.qty}`).join("、")}）` : "无")}
        ${row("水电杂费", `−¥${r.fixedCost}`)}
        ${r.rent ? row("房租", `−¥${r.rent}${r.rentNote ? `（${esc(r.rentNote)}）` : ""}`, "neg") : ""}
        ${row("现金余额", `¥${r.cash}`, r.cash >= 0 ? "" : "neg")}
        ${row("口碑", `${r.reputation}（${signed(r.repDelta)}）`)}
        ${row("接待 / 流失", `${r.served} / ${r.lost}`)}
        ${row("深度沟通 / 成交", `${r.deepTalks} / ${r.deals}`)}
      </table>
      <div class="news-board"><h3>📣 街区消息</h3><ul>${r.news.map((n) => `<li>${esc(n)}</li>`).join("")}</ul></div>
      <div class="dialog-actions">${v.phase === "gameover" ? choice({ label: "🔄 重新开始", action: "new-game", cls: "primary" }) : choice({ label: `☀️ 开始第 ${r.day + 1} 天`, action: "next-day", cls: "primary" })}</div>`;
  } else if (modal.kind === "neighbors") {
    body.innerHTML = `${close}<h2>👥 街坊</h2><div class="sub">老街坊会记住你们之间发生的事，下次进店时想起来。</div>
      ${v.neighbors
        .map(
          (n) => `<div class="neighbor"><div class="face">${NEIGHBOR_FACE[n.id] ?? "🙂"}</div><div>
            <div><b>${esc(n.name)}</b> <span class="chip core">${esc(n.role)}</span> <span class="sub">来过 ${n.visits} 次</span></div>
            <div><span class="bar"><i style="width:${n.affinity}%"></i></span>好感 ${n.affinity}</div>
            ${n.lastMemory ? `<div class="memory">💭 第 ${n.lastMemory.day} 天：「${esc(n.lastMemory.text)}」</div>` : `<div class="memory">还没有打过交道。</div>`}
          </div></div>`,
        )
        .join("")}`;
  } else if (modal.kind === "log") {
    body.innerHTML = `${close}<h2>📜 流水账</h2>
      <ul class="log-list">${v.log.slice().reverse().map((l) => `<li class="k-${l.kind}">第 ${l.day} 天 · ${esc(l.text)}</li>`).join("")}</ul>`;
  } else if (modal.kind === "menu") {
    body.innerHTML = `${close}<h2>⚙️ 菜单</h2>
      <div class="sub">对话引擎：${esc(v.ai.label)}</div>
      <div class="menu-list">
        ${v.phase === "open" && !v.talk ? choice({ label: "🌙 提前打烊", sub: "剩下的客人算流失", action: "close" }) : ""}
        ${choice({ label: "🔄 新游戏", sub: "放弃当前进度", action: "new-game" })}
        <a href="/debug.html">🐞 打开文字调试版</a>
      </div>
      <h3>🎙️ 语音</h3>
      <div class="menu-list">
        ${choice({ label: "🌐 浏览器识别", sub: support.browser ? "Chrome / Edge 自带，边说边出字幕（音频由浏览器交给其厂商的语音服务识别）" : "当前浏览器不支持", action: "voice-mode", data: { mode: "browser" }, cls: voiceMode === "browser" ? "primary" : "", disabled: !availableModes().browser })}
        ${choice({ label: "🖥️ 服务器识别", sub: v.stt?.server ? `录音上传到本游戏服务器 → ${esc(v.stt.label)}` : "服务端未配置 STT_BASE_URL", action: "voice-mode", data: { mode: "server" }, cls: voiceMode === "server" ? "primary" : "", disabled: !availableModes().server })}
        ${choice({ label: tts.enabled ? "🔊 顾客朗读：开" : "🔇 顾客朗读：关", sub: tts.supported ? "用浏览器语音读出顾客的台词" : "当前浏览器不支持", action: "toggle-tts", disabled: !tts.supported })}
      </div>
      <h3>怎么玩</h3>
      <ul>
        <li>🎙️ <b>按住麦克风（或空格键）说话，松开发送</b>；轻点一下则进入免按住模式，再点一下发送；Esc 取消。</li>
        <li>早上看街区消息备货，点货架或说「进货」调整库存和标价，说「开门营业」开张。</li>
        <li>客人进门会露出状态（满头大汗、黑眼圈……）。普通客人一键接待；有故事的客人直接开口和 Ta 聊。</li>
        <li>聊天时说中心事，Ta 会连带多买、记住你；说废话或冒犯，耐心归零就摔门走人。看到报价说「成交」即可。</li>
        <li>顾客的报价会先经过规则引擎校验，右侧紫色卡片会告诉你它拦下了什么。</li>
      </ul>`;
  }
}

// ———————————————— 事件 ————————————————

function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (el.hidden = true), 2800);
}

document.addEventListener("click", (e) => {
  const sug = e.target.closest("[data-suggest]");
  if (sug && !sug.disabled) {
    const input = $("say-input");
    if (input) {
      input.value = sug.dataset.suggest;
      input.focus();
    }
    return;
  }
  if (e.target.closest("#dialog-text") && typing.shown < typing.full.length) {
    typing.shown = typing.full.length - 1; // 点击对白框：跳过打字机效果
    return;
  }
  const open = e.target.closest("[data-open]");
  if (open) return openModal(open.dataset.open);
  if (e.target.id === "modal") return closeModal();
  const btn = e.target.closest("[data-action]");
  if (!btn || btn.disabled) return;
  runAction(btn.dataset.action, btn.dataset);
});

function runAction(a, data = {}) {
  switch (a) {
    case "close-modal": return closeModal();
    case "open-stock": return openModal("stock");
    case "open-ledger": return openModal("ledger");
    case "open-shop": closeModal(); return act("/api/open");
    case "restock": return act("/api/restock", { itemId: data.item, qty: Number(data.qty) });
    case "price": return act("/api/price", { itemId: data.item, price: Number(data.price) });
    case "quick": return act("/api/quick", { option: data.option });
    case "talk-start":
      voice.warmUp();
      return act("/api/talk/start");
    case "talk-end": return act("/api/talk/end");
    case "accept": return act("/api/talk/accept");
    case "dismiss": return act("/api/dismiss");
    case "close": closeModal(); return act("/api/close");
    case "next-day": closeModal(); return act("/api/next-day");
    case "new-game":
      if (!confirm("确定要放弃当前进度，重新开一局吗？")) return;
      closeModal();
      resetLocal();
      return act("/api/new-game");
    case "toggle-tts":
      tts.toggle();
      renderTtsToggle();
      if (modal) renderModal();
      return toast(tts.enabled ? "🔊 顾客台词朗读已打开" : "🔇 顾客台词朗读已关闭");
    case "voice-mode":
      localStorage.setItem("voiceMode", data.mode);
      pickVoiceMode();
      renderAll();
      return toast(data.mode === "server" ? "🎙️ 已切换到服务器识别" : "🎙️ 已切换到浏览器识别");
  }
}

document.addEventListener("submit", (e) => {
  if (e.target.id !== "say-form") return;
  e.preventDefault();
  sendSay($("say-input").value.trim());
});

async function sendSay(text) {
  if (!text || busy || !view.talk || view.talk.ended) return;
  const input = $("say-input");
  if (input) input.value = "";
  pendingSay = text;
  speakAsShopkeeper(text);
  transcriptSeen += 1; // 玩家这句已经演过了
  await act("/api/talk/say", { text });
}

// ———————————————— 语音输入（核心交互） ————————————————
//
// 按住 🎙️ / 空格说话 → 实时字幕 → 松开发送。
// 聊天中：这句话直接说给顾客；顾客刚进门：开口即进入深度沟通；
// 其他时候：识别简单的口令（开门营业 / 进货 / 打烊 / 成交 / 下一位 / 开始下一天……）。

const support = voiceSupport();
const coarsePointer = matchMedia("(pointer: coarse)").matches;
let voiceMode; // undefined = 还没选；null = 不可用
const mic = { state: "idle", text: "", latched: false, holding: false, downAt: 0, spaceHeld: false, bubble: null };

const voice = new VoiceInput({
  lang: "zh-CN",
  onState(s) {
    mic.state = s;
    if (s === "idle") {
      mic.latched = mic.holding = false;
      mic.bubble?.remove();
      mic.bubble = null;
    } else if (s === "processing" && mic.bubble) {
      mic.bubble.el.textContent = mic.text || "……";
    }
    renderMic();
    renderCaption();
  },
  onInterim(text) {
    mic.text = text;
    if (mic.bubble) mic.bubble.el.textContent = text || "……";
    renderCaption();
  },
  onFinal: (text) => handleUtterance(text),
  onError: (msg) => toast(msg),
  onLevel(lvl) {
    $("mic").style.setProperty("--lvl", lvl.toFixed(3));
    if (lvl > 0.12) scene.shopkeeper.talk(0.15);
  },
});

function availableModes() {
  const secure = window.isSecureContext;
  return {
    browser: secure && support.browser,
    server: secure && support.recorder && Boolean(view?.stt?.server),
  };
}

function pickVoiceMode() {
  const avail = availableModes();
  const saved = localStorage.getItem("voiceMode");
  voiceMode = avail[saved] ? saved : avail.server ? "server" : avail.browser ? "browser" : null;
  voice.setMode(voiceMode);
}

function micUnavailableReason() {
  if (voiceMode) return null;
  if (!window.isSecureContext) return "语音需要用 localhost 或 https 打开";
  if (!support.browser && !view?.stt?.server) return "这个浏览器不支持语音识别：请用 Chrome / Edge，或在服务端配置 STT";
  return "这个浏览器不能录音";
}

// 当前场景下，说话会被当成什么
function voiceContext() {
  const v = view;
  if (!v || arriving) return { ok: false, hint: "" };
  if (v.phase === "morning") return { ok: true, hint: "说「开门营业」或「进货」" };
  if (v.phase === "settlement") return { ok: true, hint: "说「开始下一天」" };
  if (v.phase === "gameover") return { ok: true, hint: "说「重新开始」" };
  if (!v.customer) return { ok: true, hint: "说「打烊」" };
  const t = v.talk;
  if (!t) return { ok: true, hint: v.energy > 0 ? `按住说话，直接和 ${v.customer.name} 聊` : "说「标准接待」或「抹零」" };
  if (t.ended) return { ok: true, hint: v.queueLeft > 0 ? "说「下一位」" : "说「送客」" };
  if (t.lastCall) return { ok: true, hint: "说「成交」或「送客」" };
  return { ok: true, hint: t.offer ? "按住说话 · 说「成交」就成交" : "按住说话，松开发送" };
}

const VOICE_COMMANDS = [
  { when: (v) => v.phase === "morning", re: /开门|营业|开张/, run: () => runAction("open-shop") },
  { when: (v) => v.phase === "morning", re: /进货|补货|货架|调价|看看货/, run: () => openModal("stock") },
  { when: (v) => v.phase === "settlement", re: /下一天|明天|开始|继续|睡觉/, run: () => runAction("next-day") },
  { when: (v) => v.phase === "settlement" || v.phase === "gameover", re: /账本|账单|看账/, run: () => openModal("ledger") },
  { when: (v) => v.phase === "gameover", re: /重新|再来|新游戏/, run: () => runAction("new-game") },
  { when: (v) => v.phase === "open" && !v.customer, re: /打烊|关门|结算|收工/, run: () => runAction("close") },
  { when: (v) => v.customer && !v.talk, re: /^(标准接待|快捷接待|正常接待|按标价)/, run: () => runAction("quick", { option: "standard" }) },
  { when: (v) => v.customer && !v.talk, re: /^(抹零|打个?九折|抹零优惠)/, run: () => runAction("quick", { option: "discount" }) },
  { when: (v) => v.customer && !v.talk, re: /^(不招待|不接待|请你出去)/, run: () => runAction("quick", { option: "decline" }) },
  { when: (v) => v.talk?.offer && !v.talk.ended, re: /^(好的?|行|那)?(就)?(成交|这么定了|这样吧|卖给你了?)(吧|了)?$/, run: () => runAction("accept") },
  { when: (v) => v.talk?.lastCall && !v.talk.ended, re: /送客|不卖了|算了/, run: () => runAction("talk-end") },
  { when: (v) => v.talk?.ended, re: /下一位|下一个|送客|再见|慢走|拜拜/, run: () => runAction("dismiss") },
];

async function handleUtterance(raw) {
  const text = raw.trim().slice(0, 200);
  if (!text) return toast("🎙️ 没听清，再说一次？");
  const norm = text.replace(/[\s，。！？、,.!?~～…]/g, "");
  const cmd = VOICE_COMMANDS.find((c) => c.when(view) && c.re.test(norm));
  if (cmd) {
    speakAsShopkeeper(text);
    return cmd.run();
  }
  const t = view.talk;
  if (t && !t.ended && !t.lastCall) return sendSay(text);
  if (view.customer && !t && view.energy > 0) {
    // 顾客刚进门：开口就是深度沟通
    pendingSay = text;
    renderCaption();
    voice.warmUp();
    await act("/api/talk/start");
    return sendSay(text);
  }
  toast(`🎙️ 「${text}」—— ${voiceContext().hint || "现在不需要说话"}`);
}

function beginListening(viaPointer) {
  if (mic.state !== "idle" || $("mic").disabled) return;
  tts.stop(); // 玩家开口：顾客立刻停下（barge-in）
  speakSeq++;
  customerChar?.stopTalking();
  mic.text = "";
  mic.latched = false;
  mic.holding = viaPointer;
  mic.downAt = performance.now();
  mic.bubble = scene.attachLabel(scene.shopkeeper, "speech listening");
  mic.bubble.el.textContent = "……";
  voice.start();
}

function renderMic() {
  const btn = $("mic");
  const reason = micUnavailableReason();
  const ctx = voiceContext();
  btn.classList.toggle("listening", mic.state === "listening");
  btn.classList.toggle("processing", mic.state === "processing");
  btn.classList.toggle("latched", mic.latched);
  btn.disabled = mic.state === "idle" && (Boolean(reason) || !ctx.ok || busy);
  $("mic-label").textContent = mic.state === "listening" ? (mic.latched ? "点一下 发送" : "松开 发送") : mic.state === "processing" ? "识别中…" : "按住 说话";
  $("mic-hint").textContent =
    mic.state === "listening" ? (mic.latched ? "正在听…再点一下发送" : coarsePointer ? "松开发送" : "松开发送 · Esc 取消")
    : mic.state === "processing" ? "识别中…"
    : reason ?? (busy ? "" : ctx.hint);
}

function renderCaption() {
  const el = $("caption");
  const said = pendingSay ?? view?.talk?.transcript.filter((x) => x.speaker === "player").at(-1)?.text;
  let html = "";
  if (mic.state === "listening") html = `🎙️ ${mic.text ? esc(mic.text) : '<span class="hint">正在听……</span>'}<span class="cursor">▍</span>`;
  else if (mic.state === "processing") html = `🎙️ ${esc(mic.text)}<span class="hint"> 识别中…</span>`;
  else if (said && (view?.talk || pendingSay)) html = `<b>你</b>「${esc(said)}」`;
  el.innerHTML = html;
  el.hidden = !html;
  el.classList.toggle("live", mic.state !== "idle");
}

const micBtn = $("mic");
micBtn.addEventListener("pointerdown", (e) => {
  if (micBtn.disabled || e.button > 0) return;
  e.preventDefault();
  if (mic.state === "listening" && mic.latched) return voice.stop(); // 免按住模式：再点一下发送
  micBtn.setPointerCapture?.(e.pointerId);
  beginListening(true);
});
const releaseMic = () => {
  if (mic.state !== "listening" || !mic.holding) return;
  mic.holding = false;
  if (performance.now() - mic.downAt < 350) {
    mic.latched = true; // 轻点：进入免按住模式
    return renderMic();
  }
  voice.stop();
};
micBtn.addEventListener("pointerup", releaseMic);
micBtn.addEventListener("pointercancel", releaseMic);
micBtn.addEventListener("contextmenu", (e) => e.preventDefault());

const isTypingTarget = (el) => el?.closest?.("input, textarea, [contenteditable]");

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (mic.state !== "idle") return voice.cancel();
    if (modal) closeModal();
    return;
  }
  if (e.code === "Space" && !isTypingTarget(e.target)) {
    e.preventDefault();
    if (e.repeat || mic.state !== "idle") return;
    mic.spaceHeld = true;
    beginListening(false);
  }
});
document.addEventListener("keyup", (e) => {
  if (e.code !== "Space" || !mic.spaceHeld) return;
  e.preventDefault();
  mic.spaceHeld = false;
  if (mic.state === "listening") voice.stop();
});

function resetLocal() {
  clearOverhead();
  if (customerChar) scene.customerLeave(customerChar);
  customerChar = null;
  customerUid = null;
  transcriptSeen = 0;
  narration = [];
}

api("/api/state")
  .then((d) => applyView(d.view, {}))
  .then(() => $("loading").classList.add("done"))
  .catch((e) => {
    $("loading").textContent = `加载失败：${e.message}`;
  });
