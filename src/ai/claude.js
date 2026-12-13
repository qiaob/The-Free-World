// Claude 对话提供者：Structured Outputs 让模型一次返回「台词 + 数值提案」。
//
// 模型分层（对应设计文档第 4 节）：
//   - 柜台实时对话：轻量高速模型 → 默认 claude-haiku-5-5，effort=low 压低首字延迟
//   - （Phase 3）日结 AI 导演：强推理模型 → claude-opus-5-5
// 都可以用环境变量覆盖。

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { NpcTurnSchema } from "./schema.js";
import { SYSTEM_PROMPT, buildContextPrompt, buildUserMessage } from "./prompt.js";

export class AiUnavailableError extends Error {
  constructor(userMessage, cause) {
    super(userMessage, { cause });
    this.userMessage = userMessage;
  }
}

export function createClaudeProvider({
  model = process.env.DIALOG_MODEL || "claude-haiku-5-5",
  effort = process.env.DIALOG_EFFORT || "low",
  timeoutMs = Number(process.env.DIALOG_TIMEOUT_MS) || 20_000,
} = {}) {
  // 凭证按 SDK 默认顺序解析：ANTHROPIC_API_KEY → ANTHROPIC_AUTH_TOKEN → `ant auth login` 的登录配置
  const client = new Anthropic({ timeout: timeoutMs, maxRetries: 1 });

  return {
    name: "claude",
    label: `Claude（${model}）`,
    async npcTurn(ctx) {
      let response;
      try {
        response = await client.messages.parse({
          model,
          max_tokens: 2048, // 给自适应思考 + JSON 留足空间
          system: [
            { type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } },
            { type: "text", text: buildContextPrompt(ctx) },
          ],
          messages: [{ role: "user", content: buildUserMessage(ctx) }],
          output_config: { effort, format: zodOutputFormat(NpcTurnSchema) },
        });
      } catch (error) {
        if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
          throw new AiUnavailableError("Claude 凭证无效或无权限", error);
        } else if (error instanceof Anthropic.RateLimitError) {
          throw new AiUnavailableError("Claude 请求过于频繁，稍后再试", error);
        } else if (error instanceof Anthropic.BadRequestError) {
          throw new AiUnavailableError(`Claude 请求参数错误：${error.message}`, error);
        } else if (error instanceof Anthropic.APIConnectionError) {
          throw new AiUnavailableError("连接 Claude 失败（网络或超时）", error);
        } else if (error instanceof Anthropic.APIError) {
          throw new AiUnavailableError(`Claude 服务异常（${error.status}）`, error);
        }
        throw new AiUnavailableError("Claude 输出无法解析", error);
      }

      if (response.stop_reason === "refusal") {
        throw new AiUnavailableError("Claude 拒绝了这一轮回复");
      }
      if (response.stop_reason === "max_tokens") {
        throw new AiUnavailableError("Claude 输出被截断");
      }
      if (!response.parsed_output) {
        throw new AiUnavailableError("Claude 输出不符合协议");
      }
      return response.parsed_output;
    },
  };
}
