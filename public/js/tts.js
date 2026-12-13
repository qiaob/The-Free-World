// 顾客语音：浏览器自带的 speechSynthesis（零成本、零配置）。
//
// 流式朗读：台词边生成边按句子切开（见 main.js 的 SentenceSplitter），一句一句排进队列，
// 第一句不用等整段生成完就开口。每个角色用不同的音高/语速区分；玩家开口时立即打断。

const PROFILES = {
  wang_yi: { pitch: 1.35, rate: 1.08 },
  xiao_lin: { pitch: 1.15, rate: 0.95 },
  lao_zhao: { pitch: 0.65, rate: 1.1 },
};

let enabled = localStorage.getItem("tts") !== "off";
let zhVoice = null;
let pending = 0; // 已排队还没读完的句子数
let epoch = 0; // stop() 之后，旧句子的回调作废
let queue = []; // 还没读完的句子，按朗读顺序：{ est, end, timer, finish }
let idleWaiters = [];
let listeners = [];

function pickVoice() {
  const voices = window.speechSynthesis?.getVoices() ?? [];
  zhVoice = voices.find((v) => /zh[-_]CN/i.test(v.lang)) ?? voices.find((v) => /^zh/i.test(v.lang)) ?? null;
}
if (window.speechSynthesis) {
  pickVoice();
  window.speechSynthesis.onvoiceschanged = pickVoice;
}

// 兜底计时：有的环境（没有中文语音、无声卡）不触发 onend，按字数估每句读多久，到点就当读完了。
// 后面的句子要等前面的读完，所以从 from 起按队列顺序累加；每开始读一句就从那一刻重排一次，
// 前面读得比估计慢，后面的跟着顺延（否则长回复读到一半就被当成读完，免按键的麦克风抢话把剩下的掐掉）
const FALLBACK_SLACK_MS = 4000;
function armFallbacks(from) {
  let t = from;
  for (const q of queue) {
    t += q.est;
    q.end = t;
    clearTimeout(q.timer);
    q.timer = setTimeout(q.finish, t - Date.now() + FALLBACK_SLACK_MS);
  }
}

function setPending(n) {
  const was = pending > 0;
  pending = Math.max(0, n);
  const now = pending > 0;
  if (was !== now) listeners.forEach((fn) => fn(now));
  if (!now) {
    const waiters = idleWaiters;
    idleWaiters = [];
    waiters.forEach((r) => r());
  }
}

export const tts = {
  get supported() {
    return Boolean(window.speechSynthesis);
  },
  get enabled() {
    return enabled && this.supported;
  },
  get speaking() {
    return pending > 0;
  },
  toggle() {
    enabled = !enabled;
    localStorage.setItem("tts", enabled ? "on" : "off");
    if (!enabled) this.stop();
    return enabled;
  },
  /** 订阅「开始说 / 说完了」，用来驱动嘴型和免按键对话的轮换 */
  onChange(fn) {
    listeners.push(fn);
  },

  /** 排队朗读一句 */
  enqueue(text, customer) {
    if (!this.enabled || !text.trim()) return;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "zh-CN";
    if (zhVoice) u.voice = zhVoice;
    const p = PROFILES[customer?.npcId] ?? { pitch: 0.8 + ((customer?.uid ?? 1) % 7) * 0.1, rate: 1.02 };
    u.pitch = p.pitch;
    u.rate = p.rate;
    const myEpoch = epoch;
    const now = Date.now();
    const q = { est: (1.2 + text.length * 0.3 / p.rate) * 1000, end: 0, timer: null, done: false };
    q.finish = () => {
      if (q.done || myEpoch !== epoch) return;
      q.done = true;
      clearTimeout(q.timer);
      queue.splice(queue.indexOf(q), 1);
      setPending(queue.length);
    };
    u.onend = u.onerror = q.finish;
    u.onstart = () => {
      if (q.done || myEpoch !== epoch) return;
      // 读到这句了：排在前面的肯定读完了（有的环境会漏发 onend）；从现在起给这句和后面的重排兜底
      for (const prev of queue.slice(0, queue.indexOf(q))) prev.finish();
      armFallbacks(Date.now());
    };
    q.end = Math.max(now, queue.at(-1)?.end ?? now) + q.est;
    q.timer = setTimeout(q.finish, q.end - now + FALLBACK_SLACK_MS);
    queue.push(q);
    setPending(queue.length);
    window.speechSynthesis.speak(u);
  },

  /** 一次性朗读一整句（非流式场景） */
  speak(text, customer) {
    this.stop();
    this.enqueue(text, customer);
    return this.whenIdle();
  },

  /** 队列读完时 resolve（没在读就立即 resolve） */
  whenIdle() {
    return pending > 0 ? new Promise((r) => idleWaiters.push(r)) : Promise.resolve();
  },

  stop() {
    epoch++;
    for (const q of queue) clearTimeout(q.timer);
    queue = [];
    window.speechSynthesis?.cancel();
    setPending(0);
  },
};

/**
 * 把流式到来的台词切成适合朗读的片段：遇到句末标点就切；
 * 一句话太长时在逗号处先切一段，让顾客尽早开口。
 */
export class SentenceSplitter {
  constructor(onSentence) {
    this.onSentence = onSentence;
    this.buf = "";
  }
  push(delta) {
    this.buf += delta;
    for (;;) {
      // 至少含一个非标点字符，再到句末标点为止（开头多出来的标点并入下一句）
      const m = this.buf.match(/^[\s\S]*?[^\s。！？!?…~～"」”』）)][\s\S]*?[。！？!?…~～]+["」”』）)]*/);
      // 「……」「～」可能还没出完：句末恰好在缓冲区末尾时先等等
      if (m && !(m[0].length === this.buf.length && /[…~～]$/.test(m[0]))) {
        this.#emit(m[0]);
        continue;
      }
      if (this.buf.length >= 14) {
        const idx = Math.max(...["，", ",", "、", "；", ";"].map((c) => this.buf.lastIndexOf(c)));
        if (idx >= 5) {
          this.#emit(this.buf.slice(0, idx + 1));
          continue;
        }
      }
      break;
    }
  }
  flush() {
    if (this.buf.trim()) this.onSentence(this.buf);
    this.buf = "";
  }
  reset() {
    this.buf = "";
  }
  #emit(part) {
    this.buf = this.buf.slice(part.length);
    this.onSentence(part);
  }
}
