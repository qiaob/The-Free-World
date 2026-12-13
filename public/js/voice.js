// 语音输入（核心交互）。
//
// 两种说话方式：
//   push  按住说话，松开发送
//   auto  免按键：一直在听，检测到「说完了」（停顿）自动发送 —— 流式对话用这个
//
// 两种识别方式：
//   browser  浏览器自带的 Web Speech API（Chrome / Edge / Safari），边说边出字
//   server   采集 16kHz PCM → WAV → POST /api/stt → 服务端转发给语音识别服务；
//            开启 partial 时，说话过程中每秒识别一次，也能边说边出字
//
// 麦克风采集走 AudioWorklet：同一路音频同时用于音量电平、语音活动检测（VAD）和录音。
// VAD 是能量 + 自适应噪声底的简单实现：连续 80ms 高于阈值算开口，持续 700ms 低于阈值算说完。

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const RATE = 16000;
const FRAME = 320; // 20ms @16kHz
const WARM_MS = 30_000;

const VAD = {
  startFrames: 4, // 80ms 高于阈值 → 开始说话
  endFrames: 35, // 700ms 低于阈值 → 说完了
  browserEndFrames: 30, // 浏览器识别：600ms 停顿且字幕已稳定
  minSpeechFrames: 12, // 少于 240ms 的声音当作噪声（咳嗽、碰麦）
  maxFrames: 750, // 一句最长 15s
  prerollFrames: 15, // 保留开口前 300ms
  partialEveryFrames: 50, // 服务器识别：说话中每 1s 出一次字幕
};

export function voiceSupport() {
  return {
    browser: Boolean(SR),
    // Brave 留着 SpeechRecognition 接口，但没有接识别服务：每次开始不到半秒就报 network 错误
    brave: Boolean(navigator.brave),
    recorder: Boolean(navigator.mediaDevices?.getUserMedia && window.AudioWorkletNode),
  };
}

const MIC_ERRORS = {
  NotAllowedError: "没有麦克风权限：请在浏览器地址栏允许使用麦克风",
  NotFoundError: "没有检测到麦克风",
  NotReadableError: "麦克风被其他程序占用了",
};

const SR_ERRORS = {
  "not-allowed": "没有麦克风权限：请在浏览器地址栏允许使用麦克风",
  "service-not-allowed": "浏览器不允许使用语音识别服务",
  network: "浏览器的语音识别服务连不上（可以在服务端配置 STT 后，到菜单里切换成「服务器识别」）",
  "audio-capture": "没有检测到麦克风",
  "language-not-supported": "浏览器不支持中文语音识别",
};
// 出了这些错，这个浏览器的识别这次就用不了了（权限、麦克风之类的问题用户还能自己解决，不算）
const SR_FATAL = new Set(["network", "service-not-allowed", "language-not-supported"]);

function rms(frame) {
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
  return Math.sqrt(sum / frame.length);
}

export function encodeWav(frames, rate = RATE) {
  const n = frames.reduce((a, f) => a + f.length, 0);
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + n * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // 单声道
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, n * 2, true);
  let o = 44;
  for (const f of frames) {
    for (let i = 0; i < f.length; i++) {
      v.setInt16(o, Math.max(-1, Math.min(1, f[i])) * 0x7fff, true);
      o += 2;
    }
  }
  return new Blob([buf], { type: "audio/wav" });
}

async function transcribe(frames, { partial = false } = {}) {
  const res = await fetch(`/api/stt${partial ? "?partial=1" : ""}`, { method: "POST", headers: { "Content-Type": "audio/wav" }, body: encodeWav(frames) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "识别失败");
  return data.text ?? "";
}

export class VoiceInput {
  constructor({ lang = "zh-CN", onInterim, onFinal, onState, onError, onLevel, onSpeech }) {
    this.lang = lang;
    this.cb = { onInterim, onFinal, onState, onError, onLevel, onSpeech };
    this.mode = null; // browser | server
    this.partial = false;
    this.state = "idle"; // idle | listening | processing
    this.auto = false;
    this.mic = null;
    this.floor = 0.008; // 噪声底（自适应）
    this.ring = [];
  }

  setMode(mode) {
    this.mode = mode;
  }

  setPartial(on) {
    this.partial = Boolean(on);
  }

  #setState(s) {
    this.state = s;
    this.cb.onState?.(s);
  }

  /** 预先打开麦克风（例如刚进入深度沟通时），第一次说话就能立刻录到 */
  warmUp() {
    if (!this.mode || this.state !== "idle") return;
    this.#ensureMic()
      .then(() => this.state === "idle" && this.#scheduleRelease())
      .catch(() => {});
  }

  /** 开始听。auto=true：免按键，由 VAD 判断什么时候说完 */
  async start({ auto = false } = {}) {
    if (this.state !== "idle" || !this.mode) return false;
    this.session = (this.session ?? 0) + 1;
    const session = this.session;
    Object.assign(this, { auto, cancelled: false, stopRequested: false, finalText: "", interimText: "", srError: null });
    this.#resetUtterance();
    clearTimeout(this.releaseTimer);
    this.#setState("listening");

    // 浏览器识别自己管麦克风，立刻开始；我们的采集只用来画电平和做 VAD
    if (this.mode === "browser") this.#startBrowser();

    try {
      await this.#ensureMic();
    } catch (e) {
      if (session !== this.session) return false;
      if (this.mode === "browser") return true; // 没有电平/VAD 也能识别（auto 模式靠字幕稳定判断说完）
      this.#reset();
      this.#setState("idle");
      this.cb.onError?.(MIC_ERRORS[e.name] ?? `打不开麦克风：${e.message}`);
      return false;
    }
    if (session !== this.session || this.state !== "listening") return false;
    if (this.mode === "server" && this.stopRequested) {
      // 麦克风还没准备好就松手了（通常是第一次授权时）：这次没录到东西
      this.#reset();
      this.#setState("idle");
      this.cb.onError?.("麦克风准备好了，请再按住说一次");
      return false;
    }
    if (this.mode === "server" && !auto) {
      // 按住说话：从按下那一刻开始录（带上 200ms 预录）
      this.recording = this.ring.slice(-10);
    }
    return true;
  }

  /** 松开 / 手动结束：提交这句话 */
  stop() {
    if (this.state !== "listening") return;
    if (this.mode === "server" && !this.mic) {
      this.stopRequested = true;
      return;
    }
    this.#setState("processing");
    if (this.mode === "browser") {
      try {
        this.rec.stop(); // 收尾结果会在 onend 里交出来
      } catch {
        this.#finish();
      }
    } else {
      const frames = this.recording ?? [];
      const spoke = this.auto ? this.speechFrames >= VAD.minSpeechFrames : this.maxRms > this.#startThreshold();
      this.recording = null;
      if (!spoke) return this.#finish("");
      transcribe(frames)
        .then((text) => this.#finish(text))
        .catch((e) => {
          this.cb.onError?.(`语音识别失败：${e.message}`);
          this.#finish("");
        });
    }
  }

  /** 取消：丢弃这次录音 */
  cancel() {
    if (this.state === "idle") return;
    this.cancelled = true;
    const rec = this.rec;
    this.rec = null;
    try {
      rec?.abort();
    } catch {}
    this.#reset();
    this.#setState("idle");
  }

  // —— 麦克风采集 ——

  async #ensureMic() {
    if (this.mic?.stream.getAudioTracks().some((t) => t.readyState === "live")) {
      if (this.mic.ctx.state === "suspended") await this.mic.ctx.resume().catch(() => {});
      return this.mic;
    }
    this.#releaseMic();
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    await ctx.audioWorklet.addModule("/js/pcm-worklet.js");
    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, "pcm-capture");
    const mute = ctx.createGain();
    mute.gain.value = 0;
    source.connect(node).connect(mute).connect(ctx.destination);
    const ratio = ctx.sampleRate / RATE;
    const rs = { phase: 0, acc: 0, count: 0, frame: new Float32Array(FRAME), n: 0 };
    // 盒式滤波降采样到 16kHz，切成 20ms 一帧
    node.port.onmessage = (e) => {
      for (const x of e.data) {
        rs.acc += x;
        rs.count++;
        rs.phase += 1;
        if (rs.phase >= ratio) {
          rs.phase -= ratio;
          rs.frame[rs.n++] = rs.acc / rs.count;
          rs.acc = 0;
          rs.count = 0;
          if (rs.n === FRAME) {
            this.#onFrame(rs.frame.slice(0));
            rs.n = 0;
          }
        }
      }
    };
    if (ctx.state === "suspended") await ctx.resume().catch(() => {});
    this.mic = { stream, ctx, node };
    return this.mic;
  }

  #releaseMic() {
    if (!this.mic) return;
    this.mic.node.port.onmessage = null;
    this.mic.stream.getTracks().forEach((t) => t.stop());
    this.mic.ctx.close().catch(() => {});
    this.mic = null;
  }

  #scheduleRelease() {
    clearTimeout(this.releaseTimer);
    this.releaseTimer = setTimeout(() => this.state === "idle" && this.#releaseMic(), WARM_MS);
  }

  #startThreshold() {
    return Math.max(0.02, this.floor * 3);
  }

  #resetUtterance() {
    Object.assign(this, { speaking: false, above: 0, silent: 0, speechFrames: 0, maxRms: 0, utter: null, sinceSpeechEnd: 0, partialAt: 0, partialBusy: false });
  }

  #onFrame(frame) {
    this.#vad(frame);
    this.#maybePartial();
  }

  // 服务器识别 + partial：说话过程中定期识别一次已录到的音频，当作实时字幕
  #maybePartial() {
    if (this.state !== "listening" || this.mode !== "server" || !this.partial || this.partialBusy) return;
    const frames = this.auto ? (this.speaking ? this.utter : null) : this.recording;
    if (!frames || frames.length - this.partialAt < VAD.partialEveryFrames) return;
    this.partialAt = frames.length;
    this.partialBusy = true;
    const session = this.session;
    transcribe(frames.slice(), { partial: true })
      .then((text) => session === this.session && this.state === "listening" && text && this.cb.onInterim?.(text))
      .catch(() => {})
      .finally(() => (this.partialBusy = false));
  }

  #vad(frame) {
    const r = rms(frame);
    const listening = this.state === "listening";
    if (!listening) {
      // 空闲时：维护预录缓冲和噪声底
      this.ring.push(frame);
      if (this.ring.length > VAD.prerollFrames) this.ring.shift();
      if (r < this.floor * 2) this.floor = Math.min(0.05, Math.max(0.002, this.floor * 0.95 + r * 0.05));
      return;
    }
    this.cb.onLevel?.(Math.min(1, r * 6));
    this.maxRms = Math.max(this.maxRms, r);
    const startTh = this.#startThreshold();
    const endTh = Math.max(0.012, this.floor * 2);

    if (this.recording) this.recording.push(frame); // 按住说话：全程录

    if (!this.speaking) {
      this.ring.push(frame);
      if (this.ring.length > VAD.prerollFrames) this.ring.shift();
      this.above = r > startTh ? this.above + 1 : 0;
      if (r < endTh) this.floor = Math.min(0.05, Math.max(0.002, this.floor * 0.97 + r * 0.03));
      if (this.above >= VAD.startFrames) {
        this.speaking = true;
        this.silent = 0;
        this.speechFrames = this.above;
        this.utter = this.ring.slice();
        this.cb.onSpeech?.(true);
      } else if (this.auto && this.mode === "browser") {
        this.#browserEndpoint();
      }
      return;
    }

    // 正在说
    this.utter.push(frame);
    if (r > endTh) {
      this.silent = 0;
      this.speechFrames++;
    } else {
      this.silent++;
    }
    const ended = this.silent >= (this.mode === "browser" ? VAD.browserEndFrames : VAD.endFrames);
    if (ended || this.utter.length >= VAD.maxFrames) {
      this.speaking = false;
      this.above = 0;
      this.cb.onSpeech?.(false);
      if (!this.auto) return;
      if (this.mode === "server") {
        if (this.speechFrames < VAD.minSpeechFrames) return this.#resetUtterance(); // 噪声，接着听
        this.recording = this.utter;
        return this.stop();
      }
      this.#browserEndpoint(true);
    }
  }

  /** 浏览器识别 + 免按键：VAD 判断停顿、且字幕已经有内容时，结束这一句 */
  #browserEndpoint(vadEnded = false) {
    const text = (this.finalText + this.interimText).trim();
    if (!text || !this.rec) return;
    const stale = performance.now() - this.lastResultAt;
    // 识别器已把这句定稿（后面没有未定的中间结果）→ 很快提交；否则看 VAD 停顿或字幕长时间不变
    const finalized = this.finalText && !this.interimText.trim();
    if ((finalized && stale > 350) || (vadEnded && stale > 250) || stale > 1200) this.stop();
  }

  // —— 浏览器识别 ——

  #startBrowser() {
    const rec = new SR();
    this.rec = rec;
    this.lastResultAt = performance.now();
    rec.lang = this.lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.onresult = (e) => {
      let finalText = "";
      let interim = "";
      for (let i = 0; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finalText += r[0].transcript;
        else interim += r[0].transcript;
      }
      this.finalText = finalText;
      this.interimText = interim;
      this.lastResultAt = performance.now();
      this.cb.onInterim?.(finalText + interim);
    };
    rec.onerror = (e) => {
      if (rec !== this.rec || e.error === "aborted" || e.error === "no-speech") return;
      this.srError = e.error;
      this.cb.onError?.(SR_ERRORS[e.error] ?? `语音识别出错：${e.error}`, { fatal: SR_FATAL.has(e.error) });
    };
    rec.onend = () => {
      if (rec !== this.rec) return;
      const text = (this.finalText + this.interimText).trim();
      // 免按键：浏览器自己停了（比如长时间没人说话），还没听到内容就悄悄重开
      if (this.auto && this.state === "listening" && !text && !this.srError) {
        try {
          rec.start();
          return;
        } catch {}
      }
      this.#finish();
    };
    // 免按键时：没有麦克风电平也能靠「字幕稳定」判断说完
    if (this.auto) {
      clearInterval(this.endpointTimer);
      this.endpointTimer = setInterval(() => this.state === "listening" && this.#browserEndpoint(), 200);
    }
    try {
      rec.start();
    } catch (e) {
      this.cb.onError?.(`语音识别启动失败：${e.message}`);
      this.#reset();
      this.#setState("idle");
    }
  }

  #finish(text) {
    if (this.state === "idle") return;
    const result = (text ?? this.finalText + this.interimText).trim();
    const auto = this.auto;
    const failed = Boolean(this.srError); // 识别出错收尾：原因已经通过 onError 提示过了
    this.#reset();
    this.#setState("idle");
    if (!this.cancelled) this.cb.onFinal?.(result, { auto, failed });
  }

  #reset() {
    clearInterval(this.endpointTimer);
    if (this.speaking) this.cb.onSpeech?.(false);
    this.#resetUtterance();
    this.cb.onLevel?.(0);
    this.rec = null;
    this.recording = null;
    this.stopRequested = false;
    this.#scheduleRelease(); // 麦克风保持一会儿；闲置后关掉（浏览器的录音指示灯随之熄灭）
  }
}
