import { createClaudeProvider } from "./claude.js";
import { mockProvider } from "./mock.js";

/**
 * AI_PROVIDER=claude  强制使用 Claude（例如用 `ant auth login` 登录、没有设置环境变量时）
 * AI_PROVIDER=mock    强制使用离线规则 NPC
 * 不设置              有 ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN 时用 Claude，否则离线
 */
export function createProvider(env = process.env) {
  const mode = (env.AI_PROVIDER || "").toLowerCase();
  if (mode === "mock") return mockProvider;
  if (mode === "claude" || env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN) {
    return createClaudeProvider();
  }
  return mockProvider;
}

export { mockProvider };
