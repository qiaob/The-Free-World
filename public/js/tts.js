// NPC 语音播报：浏览器自带的 speechSynthesis（零成本、零配置）。
// 每个角色用不同的音高/语速区分；玩家开口时立即打断（barge-in）。

const PROFILES = {
  wang_yi: { pitch: 1.35, rate: 1.08 },
  xiao_lin: { pitch: 1.15, rate: 0.92 },
  lao_zhao: { pitch: 0.65, rate: 1.1 },
};

let enabled = localStorage.getItem("tts") !== "off";
let zhVoice = null;

function pickVoice() {
  const voices = window.speechSynthesis?.getVoices() ?? [];
  zhVoice = voices.find((v) => /zh[-_]CN/i.test(v.lang)) ?? voices.find((v) => /^zh/i.test(v.lang)) ?? null;
}
if (window.speechSynthesis) {
  pickVoice();
  window.speechSynthesis.onvoiceschanged = pickVoice;
}

export const tts = {
  get supported() {
    return Boolean(window.speechSynthesis);
  },
  get enabled() {
    return enabled && this.supported;
  },
  toggle() {
    enabled = !enabled;
    localStorage.setItem("tts", enabled ? "on" : "off");
    if (!enabled) this.stop();
    return enabled;
  },
  /** 朗读一句台词，返回预计/实际时长（秒）的 Promise */
  speak(text, customer) {
    const estimate = Math.min(6, 0.6 + text.length * 0.18);
    if (!this.enabled) return Promise.resolve(estimate);
    this.stop();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "zh-CN";
    if (zhVoice) u.voice = zhVoice;
    const p = PROFILES[customer?.npcId] ?? { pitch: 0.8 + ((customer?.uid ?? 1) % 7) * 0.1, rate: 1.0 };
    u.pitch = p.pitch;
    u.rate = p.rate;
    const t0 = performance.now();
    return new Promise((resolve) => {
      u.onend = u.onerror = () => resolve((performance.now() - t0) / 1000);
      window.speechSynthesis.speak(u);
      setTimeout(() => resolve(estimate), estimate * 1000 + 4000);
    });
  },
  stop() {
    window.speechSynthesis?.cancel();
  },
};
