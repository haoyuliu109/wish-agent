import type { AgentPlan, AgentQuestion, Profile, ProfileKey, Source } from '../../shared/types.ts'
import { defaultTimeouts } from '../../shared/timeouts.ts'

export type Usage = { model: number; web: number }
export type SituationContext = {
  totalWishes: number
  wishes: { entryId: number; text: string; status: string; plan: AgentPlan | null; savedTaskId?: string }[]
}
export type AgentInput = {
  profileFields?: { id: string; field: ProfileKey; version: number }[]
  taskId: string
  wish: string
  profile: Profile
  reply: { questionId: string; text: string } | null
  plan: AgentPlan | null
  sources: Source[]
  usage: Usage
  situation?: SituationContext
  background?: boolean
  wishMemory?: {
    search(query: string, before?: number): { wishes: { entryId: number; text: string; status: string }[]; nextCursor: number | null }
    read(entryId: number): SituationContext['wishes'][number]
  }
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
export type AgentErrorCode = 'model_request' | 'search_request' | 'web_limit' | 'model_limit' | 'timeout' |
  'invalid_output' | 'invalid_source' | 'no_delivery' | 'forbidden_tool' | 'cancelled' | 'agent_failure'
export class AgentError extends Error {
  code: AgentErrorCode
  constructor(message: string, code: AgentErrorCode = 'agent_failure') { super(message); this.code = code }
}
export function agentFailure(error: unknown, signal?: AbortSignal): { code: AgentErrorCode; message: string } {
  const reason = signal?.aborted ? signal.reason : error
  if (reason instanceof AgentError) return { code: reason.code, message: reason.message }
  if (reason instanceof Error && reason.name === 'TimeoutError') return { code: 'timeout', message: '准备超时，请稍后重试。' }
  if (signal?.aborted) return { code: 'cancelled', message: '准备已停止。' }
  return { code: 'agent_failure', message: 'Agent 暂时无法完成准备，请检查服务与工具调用兼容性后重试。' }
}

export type AgentConfig = {
  baseURL: string
  model: string
  apiKey: string
  tavilyKey: string
  timeoutMs: number
  webTimeoutMs?: number
  maxModelCalls: number
  maxWebCalls: number
  concurrency: number
}
export function modelConfig(env = process.env): Pick<AgentConfig, 'baseURL' | 'model' | 'apiKey'> | null {
  if (!['AGENT_BASE_URL', 'AGENT_MODEL', 'AGENT_API_KEY'].every(key => env[key]?.trim())) return null
  const baseURL = env.AGENT_BASE_URL!.trim()
  const url = new URL(baseURL)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('AGENT_BASE_URL 需要有效的 HTTP(S) 地址。')
  return { baseURL, model: env.AGENT_MODEL!.trim(), apiKey: env.AGENT_API_KEY!.trim() }
}
export function recognitionTimeoutMs(env = process.env): number {
  const value = Number(env.RECOGNITION_TIMEOUT_MS ?? defaultTimeouts.recognition)
  if (!Number.isSafeInteger(value) || value < 1000 || value > 900000) throw new Error('RECOGNITION_TIMEOUT_MS 需要是 1000–900000 毫秒的整数。')
  return value
}
export function agentConfig(env = process.env): AgentConfig | null {
  const model = modelConfig(env)
  if (!model) return null
  function limit(key: string, fallback: number, max: number, min = 1) {
    const value = Number(env[key] ?? fallback)
    if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(key + ' 配置无效。')
    return value
  }
  const maxWebCalls = limit('AGENT_MAX_WEB_CALLS', 0, 50, 0)
  const tavilyKey = env.TAVILY_API_KEY?.trim() ?? ''
  if (maxWebCalls > 0 && !tavilyKey) return null
  return {
    ...model, tavilyKey,
    timeoutMs: limit('AGENT_TIMEOUT_MS', defaultTimeouts.agent, 900000),
    webTimeoutMs: limit('AGENT_WEB_TIMEOUT_MS', defaultTimeouts.web, 180000, 1000),
    maxModelCalls: limit('AGENT_MAX_MODEL_CALLS', 12, 100),
    maxWebCalls, concurrency: limit('AGENT_CONCURRENCY', 1, 4),
  }
}
