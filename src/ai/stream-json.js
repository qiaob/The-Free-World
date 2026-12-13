// 从「还没生成完」的 JSON 文本里，增量取出某个字符串字段的内容。
//
// 结构化输出要等整段 JSON 生成完才能解析，但台词应该一个字一个字地先出来：
// 模型按 Schema 的字段顺序输出，reply_text 是第一个字段，所以它一边生成，
// 我们就一边把已经确定的字符解码出来，推给前端显示和朗读。
// 数值字段仍然等整段生成完，交给 Zod 校验 + 规则引擎。

const SIMPLE_ESCAPES = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };

export function createFieldExtractor(field) {
  // 键前面的引号不能是转义引号（字符串值里出现的 \"reply_text\" 不算）
  const keyPattern = new RegExp(`(^|[^\\\\])"${field}"\\s*:\\s*"`);
  let buf = "";
  let pos = -1; // 字段值在 buf 中的读取位置；-1 表示还没找到键
  let done = false;
  let value = "";

  return {
    get done() {
      return done;
    },
    get value() {
      return value;
    },
    /** 喂入新的一段原始文本，返回这次新解码出的字符（可能为空串） */
    push(chunk) {
      if (done) return "";
      buf += chunk;
      if (pos < 0) {
        const m = keyPattern.exec(buf);
        if (!m) return "";
        pos = m.index + m[0].length;
      }
      let out = "";
      while (pos < buf.length) {
        const ch = buf[pos];
        if (ch === '"') {
          done = true;
          break;
        }
        if (ch !== "\\") {
          out += ch;
          pos++;
          continue;
        }
        // 转义序列：不完整时等下一段
        const next = buf[pos + 1];
        if (next === undefined) break;
        if (next in SIMPLE_ESCAPES) {
          out += SIMPLE_ESCAPES[next];
          pos += 2;
          continue;
        }
        if (next !== "u") {
          pos += 2; // 非法转义：跳过
          continue;
        }
        const hex = buf.slice(pos + 2, pos + 6);
        if (hex.length < 4) break;
        const code = parseInt(hex, 16);
        if (code >= 0xd800 && code <= 0xdbff) {
          // 代理对：需要后面紧跟 \uDC00-\uDFFF
          const low = buf.slice(pos + 6, pos + 12);
          if (low.length < 6) break;
          const lowCode = low.startsWith("\\u") ? parseInt(low.slice(2), 16) : NaN;
          if (lowCode >= 0xdc00 && lowCode <= 0xdfff) {
            out += String.fromCharCode(code, lowCode);
            pos += 12;
            continue;
          }
        }
        out += Number.isNaN(code) ? "" : String.fromCharCode(code);
        pos += 6;
      }
      value += out;
      return out;
    },
  };
}
