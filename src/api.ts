import { type AgentPlanResponse } from '../shared/types.ts'
import { defaultTimeouts } from '../shared/timeouts.ts'
import { type Idea, type IdeaCollection, type IdeaGraph } from '../shared/ideas.ts'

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

export async function getIdeaGraph(collectionId?: string | null): Promise<IdeaGraph> {
  const query = collectionId === null ? '?collectionId=all' : (collectionId ? `?collectionId=${encodeURIComponent(collectionId)}` : '')
  return api<IdeaGraph>(`/ideas${query}`)
}

export async function createIdea(data: { title: string; content: string; tags: string[]; collectionId?: string | null }): Promise<{ idea: Idea }> {
  return api<{ idea: Idea }>('/ideas', { method: 'POST', body: data })
}

export async function importWish(data: { entryId: number; collectionId?: string | null }): Promise<{ idea: Idea }> {
  return api<{ idea: Idea }>('/ideas/import', { method: 'POST', body: data })
}

export async function getCollections(): Promise<{ collections: IdeaCollection[] }> {
  return api<{ collections: IdeaCollection[] }>('/idea-collections')
}

export async function createCollection(data: { name: string; description?: string }): Promise<{ collection: IdeaCollection }> {
  return api<{ collection: IdeaCollection }>('/idea-collections', { method: 'POST', body: data })
}

export async function updateCollection(id: string, data: { name?: string; description?: string }): Promise<{ collection: IdeaCollection }> {
  return api<{ collection: IdeaCollection }>(`/idea-collections/${encodeURIComponent(id)}/update`, { method: 'POST', body: data })
}

export async function deleteCollection(id: string): Promise<void> {
  return api<void>(`/idea-collections/${encodeURIComponent(id)}/delete`, { method: 'POST', body: {} })
}

export async function moveIdea(ideaId: string, collectionId: string | null): Promise<void> {
  return api<void>(`/ideas/${encodeURIComponent(ideaId)}/move`, { method: 'POST', body: { collectionId } })
}

export const ideaDeletedEvent = 'wish-agent:idea-deleted'
export const wishDeletedEvent = 'wish-agent:wish-deleted'

export async function deleteWish(entryId: number): Promise<void> {
  const result = await api<{ ideaIds: string[] }>('/entries/' + entryId + '/delete', { method: 'POST', body: {} })
  for (const id of result.ideaIds) window.dispatchEvent(new window.CustomEvent(ideaDeletedEvent, { detail: { id } }))
  window.dispatchEvent(new window.CustomEvent(wishDeletedEvent, { detail: { entryId } }))
}

export async function deleteIdea(id: string): Promise<void> {
  try {
    await api<void>('/ideas/' + encodeURIComponent(id) + '/delete', { method: 'POST', body: {} })
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404)) throw error
  }
  window.dispatchEvent(new window.CustomEvent(ideaDeletedEvent, { detail: { id } }))
}
