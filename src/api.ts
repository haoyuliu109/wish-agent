import { type AgentPlanResponse } from '../shared/types.ts'
import { defaultTimeouts } from '../shared/timeouts.ts'

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

export async function api<T>(path: string, options: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  let response: Response
  try {
    response = await fetch('/api' + path, {
      method: options.method ?? 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: options.body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(defaultTimeouts.api)]) : AbortSignal.timeout(defaultTimeouts.api),
    })
  } catch {
    throw new ApiError(0, '无法连接服务，请检查后端是否启动，再重试。')
  }
  if (response.status === 204) return undefined as T
  const data = await response.json().catch(() => null) as { error?: string } | null
  if (!response.ok) throw new ApiError(response.status, data?.error ?? '操作失败，请稍后重试。')
  if (!data) throw new ApiError(0, '服务返回了无法识别的数据，请稍后重试。')
  return data as T
}

export function getAgentPlan(entryId: number, signal?: AbortSignal): Promise<AgentPlanResponse> {
  return api<AgentPlanResponse>('/entries/' + entryId + '/plan', { signal })
}
