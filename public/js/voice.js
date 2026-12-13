// 语音输入（核心交互）：按住说话 → 实时字幕 → 松开发送。
//
// 两种识别模式：
//   browser  浏览器自带的 Web Speech API（Chrome / Edge / Safari），零配置、有实时字幕
//   server   MediaRecorder 录音 → POST /api/stt → 服务端转发给配置好的语音识别服务
//            （任何能录音的浏览器都能用；浏览器语音服务连不上时也能工作）
//
// 麦克风流在一次说话结束后保留一会儿（WARM_MS），连续对话时按下即录，
// 不用每次都等 getUserMedia（在负载高的页面上它可能要等上一两秒）。

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const WARM_MS = 30_000;
const MIN_AUDIO_BYTES = 1200;

export function voiceSupport() {
  return {
    browser: Boolean(SR),
    recorder: Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder),
  };
}

const MIC_ERRORS = {
  NotAllowedError: "没有麦克风权限：请在浏览器地址栏允许使用麦克风",
  NotFoundError: "没有检测到麦克风",
  NotReadableError: "麦克风被其他程序占用了",
};

export class VoiceInput {
  constructor({ lang = "zh-CN", onInterim, onFinal, onState, onError, onLevel }) {
    this.lang = lang;
    this.cb = { onInterim, onFinal, onState, onError, onLevel };
    this.mode = null;
    this.state = "idle"; // idle | listening | processing
    this.stream = null;
  }

  setMode(mode) {
    this.mode = mode;
  }

  #setState(s) {
    this.state = s;
    this.cb.onState?.(s);
  }

  /** 预先打开麦克风（例如刚进入深度沟通时），第一次按下就能立刻录音 */
  warmUp() {
    if (!this.mode || this.state !== "idle") return;
    this.#getStream()
      .then(() => this.state === "idle" && this.#cleanup())
      .catch(() => {});
  }

  /** 按下：开始听 */
  async start() {
    if (this.state !== "idle" || !this.mode) return false;
    this.session = (this.session ?? 0) + 1;
    const session = this.session;
    this.cancelled = false;
    this.finalText = "";
    this.interimText = "";
    clearTimeout(this.releaseTimer);
    this.#setState("listening");

    if (this.mode === "browser") {
      // 浏览器识别自己管麦克风，立刻开始；我们另开的流只用来画音量电平
      this.#startBrowser();
      this.#getStream()
        .then((stream) => session === this.session && this.state === "listening" && this.#startMeter(stream))
        .catch(() => {});
      return true;
    }

    let stream;
    try {
      stream = await this.#getStream();
    } catch (e) {
      if (session === this.session) {
        this.#cleanup();
        this.#setState("idle");
        this.cb.onError?.(MIC_ERRORS[e.name] ?? `打不开麦克风：${e.message}`);
      }
      return false;
    }
    if (session !== this.session || this.state !== "listening") return false; // 已取消
    if (this.stopRequested) {
      // 麦克风还没准备好就松手了（通常是第一次授权时）：这次没录到东西
      this.#cleanup();
      this.#setState("idle");
      this.cb.onError?.("麦克风准备好了，请再按住说一次");
      return false;
    }
    this.#startMeter(stream);
    this.#startRecorder(stream);
    return true;
  }

  /** 松开：结束录音并提交 */
  stop() {
    if (this.state !== "listening") return;
    if (this.mode === "server" && !this.recorder) {
      this.stopRequested = true; // 等 getUserMedia 返回后再处理
      return;
    }
    this.#setState("processing");
    if (this.mode === "browser") {
      try {
        this.rec.stop(); // 收尾结果会在 onend 里交出来
      } catch {
        this.#finish();
      }
    } else if (this.recorder.state === "recording") {
      this.recorder.stop();
    } else {
      this.#finish("");
    }
  }

  /** 取消：丢弃这次录音 */
  cancel() {
    if (this.state === "idle") return;
    this.cancelled = true;
    try {
      this.rec?.abort();
    } catch {}
    if (this.recorder?.state === "recording") this.recorder.stop();
    this.#cleanup();
    this.#setState("idle");
  }

  async #getStream() {
    if (this.stream?.getAudioTracks().some((t) => t.readyState === "live")) return this.stream;
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    return this.stream;
  }

  // —— 浏览器识别 ——

  #startBrowser() {
    const rec = new SR();
    this.rec = rec;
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
      this.cb.onInterim?.(finalText + interim);
    };
    rec.onerror = (e) => {
      if (e.error === "aborted" || e.error === "no-speech") return;
      const msg = {
        "not-allowed": "没有麦克风权限：请在浏览器地址栏允许使用麦克风",
        "service-not-allowed": "浏览器不允许使用语音识别服务",
        network: "浏览器的语音识别服务连不上（可以在服务端配置 STT 后，到菜单里切换成「服务器识别」）",
        "audio-capture": "没有检测到麦克风",
        "language-not-supported": "浏览器不支持中文语音识别",
      }[e.error] ?? `语音识别出错：${e.error}`;
      this.cb.onError?.(msg);
    };
    rec.onend = () => rec === this.rec && this.#finish();
    try {
      rec.start();
    } catch (e) {
      this.cb.onError?.(`语音识别启动失败：${e.message}`);
      this.#cleanup();
      this.#setState("idle");
    }
  }

  // —— 录音 + 服务端识别 ——

  #startRecorder(stream) {
    const types = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
    const mimeType = types.find((t) => MediaRecorder.isTypeSupported?.(t)) ?? "";
    const chunks = [];
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    this.recorder = recorder;
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    recorder.onstop = async () => {
      if (this.cancelled || recorder !== this.recorder) return;
      const type = (recorder.mimeType || mimeType || "audio/webm").split(";")[0];
      const blob = new Blob(chunks, { type });
      if (blob.size < MIN_AUDIO_BYTES) return this.#finish("");
      try {
        const res = await fetch("/api/stt", { method: "POST", headers: { "Content-Type": type }, body: blob });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "识别失败");
        this.#finish(data.text);
      } catch (e) {
        this.cb.onError?.(`语音识别失败：${e.message}`);
        this.#finish("");
      }
    };
    recorder.start(250);
  }

  #finish(text) {
    if (this.state === "idle") return;
    const result = (text ?? this.finalText + this.interimText).trim();
    this.#cleanup();
    this.#setState("idle");
    if (!this.cancelled) this.cb.onFinal?.(result);
  }

  // —— 音量电平 ——

  #startMeter(stream) {
    try {
      this.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const analyser = this.audioCtx.createAnalyser();
      analyser.fftSize = 512;
      this.audioCtx.createMediaStreamSource(stream).connect(analyser);
      const buf = new Uint8Array(analyser.fftSize);
      const ctx = this.audioCtx;
      const loop = () => {
        if (this.audioCtx !== ctx) return;
        analyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (const v of buf) sum += ((v - 128) / 128) ** 2;
        this.cb.onLevel?.(Math.min(1, Math.sqrt(sum / buf.length) * 4));
        this.meterRaf = requestAnimationFrame(loop);
      };
      loop();
    } catch {
      /* 电平只是视觉反馈，失败不影响识别 */
    }
  }

  #cleanup() {
    cancelAnimationFrame(this.meterRaf);
    this.audioCtx?.close().catch(() => {});
    this.audioCtx = null;
    this.cb.onLevel?.(0);
    this.rec = null;
    this.recorder = null;
    this.stopRequested = false;
    // 麦克风保持一会儿，连续说话时不用重新打开；闲置后关掉（浏览器的录音指示灯随之熄灭）
    clearTimeout(this.releaseTimer);
    this.releaseTimer = setTimeout(() => {
      if (this.state !== "idle") return;
      this.stream?.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }, WARM_MS);
  }
}
