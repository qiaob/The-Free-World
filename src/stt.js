// 服务端语音识别（可选）。
//
// Claude API 不接收音频输入，所以语音转文字需要单独的服务。这里对接业界通用的
// 「/audio/transcriptions」接口形状（multipart：file + model + language），
// 可以指向云端服务，也可以指向本地部署的 Whisper / SenseVoice 等推理服务。
//
//   STT_BASE_URL   例如 http://localhost:8000/v1（不设置则关闭服务端识别，前端使用浏览器识别）
//   STT_API_KEY    可选，以 Bearer 方式发送
//   STT_MODEL      默认 whisper-1
//   STT_LANGUAGE   默认 zh
//   STT_PARTIAL    设为 1 时，免按键说话过程中每秒识别一次已录到的音频，做实时字幕（识别请求数会变多）

const EXT = { "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "mp4", "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-wav": "wav" };

export function createStt(env = process.env) {
  const base = env.STT_BASE_URL?.replace(/\/+$/, "");
  if (!base) return null;
  const model = env.STT_MODEL || "whisper-1";
  const language = env.STT_LANGUAGE || "zh";
  const timeoutMs = Number(env.STT_TIMEOUT_MS) || 20_000;
  return {
    label: `${model} @ ${new URL(base).host}`,
    /** partial=true：说话过程中的中间识别（实时字幕），会带上 X-STT-Partial 头，方便服务端区分/限流 */
    async transcribe(audio, mimeType, { partial = false } = {}) {
      const type = mimeType.split(";")[0];
      const form = new FormData();
      form.append("file", new Blob([audio], { type }), `speech.${EXT[type] ?? "webm"}`);
      form.append("model", model);
      form.append("language", language);
      form.append("response_format", "json");
      const res = await fetch(`${base}/audio/transcriptions`, {
        method: "POST",
        headers: {
          ...(env.STT_API_KEY ? { Authorization: `Bearer ${env.STT_API_KEY}` } : {}),
          ...(partial ? { "X-STT-Partial": "1" } : {}),
        },
        body: form,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`语音识别服务返回 ${res.status}`);
      const data = await res.json();
      return String(data.text ?? "").trim();
    },
  };
}

export const AUDIO_TYPES = Object.keys(EXT);
