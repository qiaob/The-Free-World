// AI 结构化输出协议：每一轮深度沟通，LLM 必须同时返回「台词」和「数值提案」。
// 这里只约束形状；数值是否合法由 src/engine/guardrails.js 决定。

import { z } from "zod";

// 注意：reply_text 必须是第一个字段。模型按字段顺序生成，流式接口靠它在 JSON 还没生成完时
// 就把台词推给前端（见 src/ai/stream-json.js）。
export const NpcTurnSchema = z.object({
  reply_text: z.string().describe("顾客这一轮说的话，口语化中文，1~3 句，不超过 80 字"),
  emotion: z.enum(["happy", "satisfied", "neutral", "hesitant", "annoyed", "angry", "sad"]),
  hit_pain_point: z.boolean().describe("老板这句话是否说中了顾客的隐藏痛点"),
  patience_delta: z.number().int().describe("-2 到 +1"),
  affinity_delta: z.number().int().describe("-10 到 +8"),
  deal: z.object({
    status: z.enum(["none", "offer", "leave"]),
    items: z.array(
      z.object({
        item_id: z.string(),
        qty: z.number().int(),
        unit_price: z.number().int().describe("顾客愿意支付的单价，整数元"),
      }),
    ),
  }),
  memory_summary: z.string().describe("顾客第一人称，一句话总结对这位老板的印象，不超过 40 字"),
});
