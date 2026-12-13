// Claude 对话提供者：Structured Outputs 让模型一次返回「台词 + 数值提案」。
//
// 模型分层（对应设计文档第 4 节）：
//   - 柜台实时对话：轻量高速模型 → 默认 claude-haiku-5-5，effort=low 压低首字延迟
//   - （Phase 3）日结 AI 导演：强推理模型 → claude-opus-5-5
// 都可以用环境变量覆盖。
//
// 三种调用方式：
//   opening        顾客进门时的一句开场白（纯文本，只是台词，不影响数值）
//   npcTurn        一次性返回（调试版界面、非流式接口）
//   npcTurnStream  流式：reply_text 是 Schema 的第一个字段，边生成边把台词推给前端，
//                  前端边显示边朗读；整段 JSON 生成完后再走 Zod 校验 + 规则引擎

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { NpcTurnSchema } from "./schema.js";
import { SYSTEM_PROMPT, OPENING_PROMPT, OPENING_USER_MESSAGE, buildContextPrompt, buildOpeningContext, buildUserMessage } from "./prompt.js";
import { createFieldExtractor } from "./stream-json.js";

export class AiUnavailableError extends Error {
  constructor(userMessage, cause) {
    super(userMessage, { cause });
    this.userMessage = userMessage;
  }
}

function mapError(error) {
  if (error instanceof AiUnavailableError) return error;
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
    return new AiUnavailableError("Claude 凭证无效或无权限", error);
  } else if (error instanceof Anthropic.RateLimitError) {
    return new AiUnavailableError("Claude 请求过于频繁，稍后再试", error);
  } else if (error instanceof Anthropic.BadRequestError) {
    return new AiUnavailableError(`Claude 请求参数错误：${error.message}`, error);
  } else if (error instanceof Anthropic.APIConnectionError) {
    return new AiUnavailableError("连接 Claude 失败（网络或超时）", error);
  } else if (error instanceof Anthropic.APIError) {
    return new AiUnavailableError(`Claude 服务异常（${error.status}）`, error);
  }
  return new AiUnavailableError("Claude 输出无法解析", error);
}

/** 模型偶尔会加引号、前缀或多写几行：只留第一行的台词本身 */
export function cleanOpening(text) {
  const line = String(text ?? "").split("\n").map((s) => s.trim()).find(Boolean) ?? "";
  return line
    .replace(/^(顾客|我|你)[：:]\s*/, "")
    .replace(/^[「“"']+|[」”"']+$/g, "")
    .trim()
    .slice(0, 80);
}

function checkResponse(response) {
  if (response.stop_reason === "refusal") throw new AiUnavailableError("Claude 拒绝了这一轮回复");
  if (response.stop_reason === "max_tokens") throw new AiUnavailableError("Claude 输出被截断");
  if (!response.parsed_output) throw new AiUnavailableError("Claude 输出不符合协议");
  return response.parsed_output;
}

export function createClaudeProvider({
  model = process.env.DIALOG_MODEL || "claude-haiku-5-5",
  effort = process.env.DIALOG_EFFORT || "low",
  thinking = process.env.DIALOG_THINKING || "adaptive", // adaptive | off
  timeoutMs = Number(process.env.DIALOG_TIMEOUT_MS) || 20_000,
  client = null,
} = {}) {
  // 凭证按 SDK 默认顺序解析：ANTHROPIC_API_KEY → ANTHROPIC_AUTH_TOKEN → `ant auth login` 的登录配置
  client ??= new Anthropic({ timeout: timeoutMs, maxRetries: 1 });

  const request = (ctx) => ({
    model,
    max_tokens: 2048, // 给自适应思考 + JSON 留足空间
    // 默认保持自适应思考：effort=low 时简单的轮次会直接跳过思考。
    // 追求极致首字延迟时可设 DIALOG_THINKING=off（effort 为 low/medium/high 时可用）
    ...(thinking === "off" ? { thinking: { type: "disabled" } } : {}),
    system: [
      { type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } },
      { type: "text", text: buildContextPrompt(ctx) },
    ],
    messages: [{ role: "user", content: buildUserMessage(ctx) }],
    output_config: { effort, format: zodOutputFormat(NpcTurnSchema) },
  });

  return {
    name: "claude",
    label: `Claude（${model}）`,
    streaming: true,

    /** 顾客进门的开场白。走进门的动画会盖住这点等待；超时或出错由调用方换成固定句式 */
    async opening(ctx, { timeoutMs: openingTimeoutMs = 8_000 } = {}) {
      let response;
      try {
        response = await client.messages.create(
          {
            model,
            max_tokens: 1024, // 一句话；留点余量给自适应思考
            ...(thinking === "off" ? { thinking: { type: "disabled" } } : {}),
            system: [
              { type: "text", text: OPENING_PROMPT },
              { type: "text", text: buildOpeningContext(ctx) },
            ],
            messages: [{ role: "user", content: OPENING_USER_MESSAGE }],
            output_config: { effort },
          },
          { timeout: openingTimeoutMs, maxRetries: 0 },
        );
      } catch (error) {
        throw mapError(error);
      }
      if (response.stop_reason === "refusal") throw new AiUnavailableError("Claude 拒绝了开场白");
      const text = cleanOpening(response.content.filter((b) => b.type === "text").map((b) => b.text).join(""));
      if (!text) throw new AiUnavailableError("Claude 没有给出开场白");
      return text;
    },

    async npcTurn(ctx) {
      let response;
      try {
        response = await client.messages.parse(request(ctx));
      } catch (error) {
        throw mapError(error);
      }
      return checkResponse(response);
    },

    /** onReply(delta)：台词每多出几个字就调用一次 */
    async npcTurnStream(ctx, { onReply } = {}) {
      const reply = createFieldExtractor("reply_text");
      let response;
      try {
        const stream = client.messages.stream(request(ctx));
        stream.on("text", (delta) => {
          const out = reply.push(delta);
          if (out) onReply?.(out);
        });
        response = await stream.finalMessage();
      } catch (error) {
        throw mapError(error);
      }
      return checkResponse(response);
    },
  };
}
