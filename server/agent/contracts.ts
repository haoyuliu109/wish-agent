import type { AgentPlan, AgentQuestion, Profile, Source } from '../../shared/types.ts'

export type Usage = { model: number; web: number }
export type AgentInput = {
  taskId: string
  wish: string
  profile: Profile
  reply: { questionId: string; text: string } | null
  plan: AgentPlan | null
  sources: Source[]
  usage: Usage
}
export type AgentUpdate = {
  stage?: string
  note?: string
  plan?: AgentPlan
  source?: Source
  consume?: keyof Usage
}
export type AgentOutcome = { status: 'ready'; plan: AgentPlan } | { status: 'waiting_user'; question: AgentQuestion }
export type AgentExecutor = {
  run(input: AgentInput, update: (event: AgentUpdate) => void, signal: AbortSignal): Promise<AgentOutcome>
  close?(): Promise<void>
}
export class AgentError extends Error {}

export type AgentConfig = {
  baseURL: string
  model: string
  apiKey: string
  tavilyKey: string
  timeoutMs: number
  maxModelCalls: number
  maxWebCalls: number
  concurrency: number
}
export function agentConfig(env = process.env): AgentConfig | null {
  const configured = ['AGENT_BASE_URL', 'AGENT_MODEL', 'AGENT_API_KEY', 'TAVILY_API_KEY'].every(key => env[key]?.trim())
  if (!configured) return null
  const baseURL = env.AGENT_BASE_URL!.trim()
  const url = new URL(baseURL)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('AGENT_BASE_URL 需要有效的 HTTP(S) 地址。')
  function limit(key: string, fallback: number, max: number) {
    const value = Number(env[key] ?? fallback)
    if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new Error(key + ' 配置无效。')
    return value
  }
  return {
    baseURL, model: env.AGENT_MODEL!.trim(), apiKey: env.AGENT_API_KEY!.trim(), tavilyKey: env.TAVILY_API_KEY!.trim(),
    timeoutMs: limit('AGENT_TIMEOUT_MS', 180000, 900000), maxModelCalls: limit('AGENT_MAX_MODEL_CALLS', 12, 100),
    maxWebCalls: limit('AGENT_MAX_WEB_CALLS', 8, 50), concurrency: limit('AGENT_CONCURRENCY', 1, 4),
  }
}
