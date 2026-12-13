// 前端只负责展示和收集操作；所有规则都在服务端执行。

const $ = (id) => document.getElementById(id);
let view = null;
let busy = false;
let pendingText = null;

const AVATARS = { wang_yi: "👵", xiao_lin: "🧑‍🎓", lao_zhao: "🚕" };
const EMOTION_ICON = { happy: "😄", satisfied: "😊", neutral: "😐", hesitant: "🤔", annoyed: "😒", angry: "😠", sad: "😢" };
const WEATHER_ICON = { sunny: "☀️", rain: "🌧️", hot: "🥵" };

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const signed = (n) => (n > 0 ? `+${n}` : `${n}`);

async function api(path, body) {
  const res = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json();
  if (data.view) view = data.view;
  if (!res.ok) throw new Error(data.error || "请求失败");
  return data;
}

async function act(path, body = {}) {
  if (busy) return;
  busy = true;
  render();
  try {
    await api(path, body);
  } catch (e) {
    toast(e.message);
  } finally {
    busy = false;
    pendingText = null;
    render();
  }
}

function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (el.hidden = true), 2800);
}

// ———————————————————— 渲染 ————————————————————

function render() {
  if (!view) return;
  renderStats();
  renderShelf();
  renderCounter();
  renderSide();
}

function renderStats() {
  const v = view;
  const rentWarn = v.daysToRent <= 1;
  $("stats").innerHTML = [
    `<span class="stat">📅 第 ${v.day} 天 ${v.weather.icon}${esc(v.weather.label)}</span>`,
    `<span class="stat">💰 ¥${v.cash}</span>`,
    `<span class="stat">⭐ 口碑 ${v.reputation}</span>`,
    `<span class="stat">⚡ 精力 ${v.maxEnergy == null ? "不限" : `${v.energy}/${v.maxEnergy}`}</span>`,
    `<span class="stat ${rentWarn ? "warn" : ""}">🏠 ${v.daysToRent === 0 ? "今天交房租" : `${v.daysToRent} 天后交房租`}（¥${v.rentAmount}）</span>`,
  ].join("");
  $("ai-badge").textContent = `对话引擎：${v.ai.label}`;
}

function renderShelf() {
  const morning = view.phase === "morning";
  const rows = view.inventory
    .map((it) => {
      const expiry = it.nextExpiry ? `<span class="expiry">⏰第${it.nextExpiry}天过期</span>` : "";
      const price = morning
        ? `<input class="price-input" type="number" min="${it.priceRange[0]}" max="${it.priceRange[1]}" value="${it.price}" data-price="${it.itemId}" title="建议零售价 ¥${it.basePrice}，可调 ¥${it.priceRange[0]}~¥${it.priceRange[1]}">`
        : `¥${it.price}`;
      const restock = morning
        ? `<div class="restock-btns">${[1, 5, 10].map((q) => `<button class="btn light small" data-action="restock" data-item="${it.itemId}" data-qty="${q}" ${busy ? "disabled" : ""}>+${q}</button>`).join("")}</div>`
        : "";
      return `<tr>
        <td>${esc(it.name)}<br>${expiry}</td>
        <td class="num ${it.stock === 0 ? "stock-zero" : ""}">${it.stock}</td>
        <td class="num">¥${it.cost}</td>
        <td class="num">${price}</td>
        ${morning ? `<td>${restock}</td>` : ""}
      </tr>`;
    })
    .join("");
  $("shelf").innerHTML = `
    <table>
      <thead><tr><th>商品</th><th class="num">库存</th><th class="num">进价</th><th class="num">标价</th>${morning ? "<th>进货</th>" : ""}</tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="shelf-hint">${morning ? "早上可以进货、调价（建议零售价以上的标价，快捷接待的客人可能嫌贵）。" : "营业中不能进货和调价。"}</div>`;
}

function renderCounter() {
  const el = $("counter");
  const v = view;
  if (v.phase === "morning") return (el.innerHTML = morningHtml());
  if (v.phase === "settlement" || v.phase === "gameover") return (el.innerHTML = reportHtml());
  if (!v.customer) {
    el.innerHTML = `<div class="hero"><div class="big">🌙</div><p>今天的客人都招呼完了。</p>
      <button class="btn" data-action="close" ${busy ? "disabled" : ""}>打烊结算</button></div>`;
    return;
  }
  el.innerHTML = customerHtml() + (v.talk ? talkHtml() : quickHtml());
  const chat = el.querySelector(".chat");
  if (chat) chat.scrollTop = chat.scrollHeight;
  const input = el.querySelector("#say-input");
  if (input && !busy) input.focus();
}

function morningHtml() {
  const v = view;
  const news = v.lastReport?.news ?? ["🗣️ 新店开张，街坊们都在好奇这家店卖些什么。"];
  return `<div class="hero">
    <div class="big">${WEATHER_ICON[v.weather.id] ?? "☀️"}</div>
    <p><b>第 ${v.day} 天早上</b> · 今天${esc(v.weather.label)}</p>
    <ul class="news">${news.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>
    <p class="meta">看看昨天的街区消息，想想今天会来什么客人，提前备货。</p>
    <button class="btn green" data-action="open" ${busy ? "disabled" : ""}>开门营业</button>
  </div>`;
}

function customerHtml() {
  const c = view.customer;
  const avatar = AVATARS[c.npcId] ?? "🙂";
  return `<div class="customer">
    <div class="avatar">${avatar}</div>
    <div>
      <div class="customer-name">${esc(c.name)} ${c.tier === "core" ? `<span class="chip core">老街坊 · ${esc(c.title)}</span>` : `<span class="chip">路人</span>`}</div>
      <div>${c.tags.map((t) => `<span class="chip tag">${esc(t)}</span>`).join("")}</div>
      <div class="meta">性格：${esc(c.personality)} · 好感 <span class="bar"><i style="width:${c.affinity}%"></i></span>${c.affinity} · 溢价上限 +${c.premiumCapPct}% · 后面还有 ${view.queueLeft} 位客人</div>
    </div>
  </div>`;
}

function quickHtml() {
  const d = busy ? "disabled" : "";
  const noEnergy = view.energy != null && view.energy <= 0 ? "disabled" : d; // energy 为 null：不限次数
  return `<div class="actions">
    <button class="btn action-card" data-action="quick" data-option="standard" ${d}>⚡ 标准接待<small>按标价卖 Ta 的核心需求</small></button>
    <button class="btn light action-card" data-action="quick" data-option="discount" ${d}>🎁 抹零优惠<small>九折，好感 +3</small></button>
    <button class="btn blue action-card" data-action="talk-start" ${noEnergy}>💬 深度沟通<small>${view.maxEnergy == null ? "不限次数" : "消耗 1 精力"} · 高风险高回报</small></button>
    <button class="btn ghost action-card" data-action="quick" data-option="decline" ${d}>🚪 不招待<small>让 Ta 走</small></button>
  </div>`;
}

function talkHtml() {
  const t = view.talk;
  const hearts = "❤️".repeat(t.patience) + "🤍".repeat(Math.max(0, t.maxPatience - t.patience));
  const bubbles = t.transcript.map(bubbleHtml).join("");
  const thinking = busy && pendingText ? `<div class="bubble player">${esc(pendingText)}</div><div class="thinking">对方正在想……</div>` : "";
  const offer = t.offer && !t.ended ? offerHtml(t.offer, t.lastCall) : "";
  let footer;
  if (t.ended) {
    const msg = {
      deal: `✅ 成交！收入 ¥${t.ended.revenue}`,
      patience_out: "💢 顾客耐心耗尽，摔门而去（口碑 -2）",
      angry_left: "💢 顾客被惹恼了，摔门而去（口碑 -2）",
      npc_left: "🚶 顾客离开了",
      player_end: "🚶 你结束了对话，顾客离开了",
    }[t.ended.reason];
    footer = `<div class="ended">${msg}</div><div class="actions"><button class="btn" data-action="dismiss" ${busy ? "disabled" : ""}>迎接下一位</button></div>`;
  } else if (t.lastCall) {
    footer = `<div class="actions"><button class="btn ghost" data-action="talk-end" ${busy ? "disabled" : ""}>不卖了，送客</button></div>`;
  } else {
    footer = `
      <form class="say" id="say-form">
        <input id="say-input" maxlength="200" autocomplete="off" placeholder="对顾客说点什么……（观察 Ta 的状态，聊到痛点能恢复耐心）" ${busy ? "disabled" : ""}>
        <button class="btn" type="submit" ${busy ? "disabled" : ""}>说</button>
      </form>
      <div class="suggest">
        ${["您好，需要点什么？", "看你脸色不太好，怎么了？", "今天给你算便宜点"].map((s) => `<button data-suggest="${esc(s)}">${esc(s)}</button>`).join("")}
        <button class="btn ghost small" data-action="talk-end" ${busy ? "disabled" : ""}>结束对话</button>
      </div>`;
  }
  return `<div class="talk">
    <div class="meta">深度沟通 · 第 ${t.round}/${t.maxRounds} 轮 · 耐心 <span class="patience">${hearts}</span></div>
    <div class="chat">${bubbles}${thinking}</div>
    ${offer}
    ${footer}
  </div>`;
}

function bubbleHtml(turn) {
  if (turn.speaker === "player") return `<div class="bubble player">${esc(turn.text)}</div>`;
  const chips = [
    `<span class="chip ${turn.patienceDelta >= 0 ? "pos" : "neg"}">耐心 ${signed(turn.patienceDelta)}</span>`,
    `<span class="chip ${turn.affinityDelta >= 0 ? "pos" : "neg"}">好感 ${signed(turn.affinityDelta)}</span>`,
    turn.hitPainPoint ? `<span class="chip pain">💡 说中痛点</span>` : "",
  ].join("");
  const notes = turn.notes?.length ? notesHtml(turn.notes) : "";
  return `<div class="bubble npc">${EMOTION_ICON[turn.emotion] ?? ""} ${esc(turn.text)}<div class="deltas">${chips}</div>${notes}</div>`;
}

function notesHtml(notes) {
  const head = notes.slice(0, 3).map((n) => `<div>${esc(n)}</div>`).join("");
  const rest = notes.slice(3);
  const more = rest.length ? `<details><summary>护栏还拦下了另外 ${rest.length} 处</summary>${rest.map((n) => `<div>${esc(n)}</div>`).join("")}</details>` : "";
  return `<div class="notes">${head}${more}</div>`;
}

function offerHtml(offer, lastCall) {
  return `<div class="offer">
    <div class="offer-title">${lastCall ? "⚠️ 最后报价" : "🧾 顾客报价"}（已通过护栏校验）</div>
    <ul>${offer.lines.map((l) => `<li>${esc(l.name)} ×${l.qty} @ ¥${l.unitPrice}${l.kind === "bonus" ? " <span class='chip pain'>连带</span>" : l.kind === "impulse" ? " <span class='chip pain'>冲动消费</span>" : ""}</li>`).join("")}</ul>
    <button class="btn green" data-action="accept" ${busy ? "disabled" : ""}>✅ 成交 ¥${offer.total}</button>
    <span class="meta">${lastCall ? "顾客不想再聊了" : "也可以继续聊，争取更好的结果"}</span>
  </div>`;
}

function reportHtml() {
  const r = view.lastReport;
  if (!r) return "";
  const over = view.phase === "gameover";
  const row = (k, v, cls = "") => `<tr><td>${k}</td><td class="${cls}">${v}</td></tr>`;
  return `<div class="hero">
    <div class="big">${over ? "💸" : "📒"}</div>
    <p><b>第 ${r.day} 天 · ${over ? "破产了" : "日结"}</b></p>
    <table class="report">
      ${row("营业额", `¥${r.revenue}`, "pos-num")}
      ${row("商品成本", `-¥${r.cogs}`)}
      ${row("毛利", `¥${r.grossProfit}`, r.grossProfit >= 0 ? "pos-num" : "neg-num")}
      ${row("今日进货支出", `¥${r.restockSpend}`)}
      ${row("过期损耗", r.expired.length ? `-¥${r.expiredLoss}（${r.expired.map((e) => `${esc(e.name)}×${e.qty}`).join("、")}）` : "无")}
      ${row("水电杂费", `-¥${r.fixedCost}`)}
      ${r.rent ? row("房租", `-¥${r.rent}${r.rentNote ? `（${esc(r.rentNote)}）` : ""}`, "neg-num") : ""}
      ${row("现金余额", `¥${r.cash}`, r.cash >= 0 ? "" : "neg-num")}
      ${row("口碑", `${r.reputation}（${signed(r.repDelta)}）`)}
      ${row("接待 / 流失", `${r.served} / ${r.lost}`)}
      ${row("深度沟通 / 成交", `${r.deepTalks} / ${r.deals}`)}
    </table>
    <ul class="news">${r.news.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>
    ${over ? `<button class="btn" data-action="new-game">重新开始</button>` : `<button class="btn green" data-action="next-day" ${busy ? "disabled" : ""}>开始第 ${r.day + 1} 天</button>`}
  </div>`;
}

function renderSide() {
  $("neighbors").innerHTML = view.neighbors
    .map(
      (n) => `<div class="neighbor">
        <div>${AVATARS[n.id] ?? "🙂"} <b>${esc(n.name)}</b> <span class="meta">${esc(n.role)} · 来过 ${n.visits} 次</span></div>
        <div class="meta">好感 <span class="bar"><i style="width:${n.affinity}%"></i></span>${n.affinity}</div>
        ${n.lastMemory ? `<div class="memory">💭 第${n.lastMemory.day}天：「${esc(n.lastMemory.text)}」</div>` : ""}
      </div>`,
    )
    .join("");
  $("log").innerHTML = view.log
    .slice()
    .reverse()
    .map((l) => `<li class="k-${l.kind}">D${l.day} · ${esc(l.text)}</li>`)
    .join("");
}

// ———————————————————— 事件 ————————————————————

document.addEventListener("click", (e) => {
  const suggest = e.target.closest("[data-suggest]");
  if (suggest) {
    const input = $("say-input");
    if (input) {
      input.value = suggest.dataset.suggest;
      input.focus();
    }
    return;
  }
  const btn = e.target.closest("[data-action]");
  if (!btn || btn.disabled) return;
  const { action } = btn.dataset;
  switch (action) {
    case "new-game":
      if (confirm("确定要放弃当前进度，重新开一局吗？")) act("/api/new-game");
      break;
    case "restock":
      act("/api/restock", { itemId: btn.dataset.item, qty: Number(btn.dataset.qty) });
      break;
    case "open":
      act("/api/open");
      break;
    case "quick":
      act("/api/quick", { option: btn.dataset.option });
      break;
    case "talk-start":
      act("/api/talk/start");
      break;
    case "talk-end":
      act("/api/talk/end");
      break;
    case "accept":
      act("/api/talk/accept");
      break;
    case "dismiss":
      act("/api/dismiss");
      break;
    case "close":
      act("/api/close");
      break;
    case "next-day":
      act("/api/next-day");
      break;
  }
});

document.addEventListener("change", (e) => {
  const input = e.target.closest("[data-price]");
  if (input) act("/api/price", { itemId: input.dataset.price, price: Number(input.value) });
});

document.addEventListener("submit", (e) => {
  if (e.target.id !== "say-form") return;
  e.preventDefault();
  const text = $("say-input").value.trim();
  if (!text) return;
  pendingText = text;
  act("/api/talk/say", { text });
});

api("/api/state").then(render).catch((e) => toast(e.message));
