import type { Idea } from './ideas.ts'

export const profileKeys = ['occupation', 'skills', 'interests', 'goals', 'preferences'] as const
export type ProfileKey = typeof profileKeys[number]
export type Profile = Record<typeof profileKeys[number], string>
export type ProfileFieldMeta = {
  id: string; version: number; updatedAt: string | null
  source: 'manual' | 'automatic' | 'migration' | 'empty'
}
export type ProfileSnapshot = { profile: Profile; revision: number; fields: Record<ProfileKey, ProfileFieldMeta> }
export type User = { id: number; username: string; profile: Profile }
export const memoryCategories = ['skill', 'background', 'expression', 'planning'] as const
export type MemoryCategory = typeof memoryCategories[number]
export type MemoryFact = {
  id: string; category: MemoryCategory; key: string; content: string; sourceQuote: string
  sourceId: string; version: number; updatedAt: string
}
export type MemoryReference = { id: string; version: number; field?: ProfileKey; content?: string }
export type MemoryFailureCode = 'not_configured' | 'timeout' | 'model_request' | 'invalid_output' | 'invalid_update' | 'conflict' | 'storage'
export type MemoryStatus = {
  load: 'loaded' | 'failed'; save: 'saved' | 'unchanged' | 'failed'
  error?: { code: MemoryFailureCode; message: string }
}
export type Mode = 'input' | 'output'
export type Entry = { id: number; mode: Mode; text: string; createdAt: string }
export type HistoricalRecommendation = { id: string; text: string; entryId: number; taskId: string }
export type WishBatchStatus = 'queued' | 'recognizing' | 'ready' | 'failed' | 'not_connected'
export type WishStepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped'
export type WishProgress = Record<'save' | 'split' | 'plan' | 'profile', WishStepStatus>
export type WishBatch = {
  id: string
  requestId: string
  text: string
  status: WishBatchStatus
  error: string
  createdAt: string
  entries: (Entry & { agentStatus?: AgentStatus; isIdea?: boolean; ideaId?: string | null; ideaAnalysis?: Idea['analysis'] | null })[]
  steps: WishProgress
  processing: boolean
  memoryError: string
}
export type Source = { title: string; url: string }
export type PlanOverviewPart =
  | { type: 'text'; text: string }
  | { type: 'plan'; label: string; entryId: number; taskId?: string }
export type AgentPlan = {
  overview?: PlanOverviewPart[]
  memoryReferences?: MemoryReference[]
  title: string
  understanding: string
  completed: string[]
  steps: string[]
  body: string
  sources: Source[]
  assumptions: string[]
  nextAction: string
  relatedEntries?: { entryId: number; reason: string; text?: string }[]
}
export type AgentStatus = 'not_connected' | 'queued' | 'running' | 'waiting_user' | 'ready' | 'failed' | 'cancelled'
export type AgentQuestion = { id: string; text: string }
export type PlanIdeaSource = { id: string; title: string; deleted: boolean }
export type PlanWishSource = { entryId: number; title: string; deleted: boolean }
export type AgentPlanResponse = {
  sourceIdeas?: PlanIdeaSource[]
  sourceWish?: PlanWishSource | null
  memory?: MemoryStatus
  entryId: number
  taskId: string | null
  status: AgentStatus
  stage: string
  plan: AgentPlan | null
  question: AgentQuestion | null
  message: string
  progress: string[]
  sources: Source[]
}
export type ViewPage<T> = { items: T[]; nextCursor: string | null }
export type ViewUserRecord = {
  sourceWish?: PlanWishSource | null
  id: string
  kind: 'input' | 'output' | 'answer' | 'batch'
  text: string
  createdAt: string
  entryId: number | null
  taskId: string | null
  question: string | null
  batch?: WishBatch
}
export type ViewAgentRun = {
  taskId: string
  entryId: number
  input: string
  createdAt: string
  updatedAt: string
  status: AgentStatus
  stage: string
  summary: string
}
export type WorkEventData = {
  status?: AgentStatus
  stage?: string
  note?: string
  message?: string
  source?: Source
  plan?: AgentPlan
  question?: AgentQuestion
  answer?: string
}
export type WorkEventKind = 'created' | 'status' | 'progress' | 'source' | 'plan' | 'question' | 'answer'
export type ViewWorkEvent = { id: number; kind: WorkEventKind; createdAt: string; data: WorkEventData }
export type ViewAgentRunDetail = ViewAgentRun & {
  sourceIdeas?: PlanIdeaSource[]
  sourceWish?: PlanWishSource | null
  plan: AgentPlan | null
  question: AgentQuestion | null
  message: string
  progress: string[]
  sources: Source[]
  answers: { question: string; answer: string; createdAt: string }[]
  events: ViewWorkEvent[]
  legacy: boolean
}
export function emptyProfile(): Profile {
  return { occupation: '', skills: '', interests: '', goals: '', preferences: '' }
}
export function normalizeProfile(value: unknown): Profile {
  const profile = emptyProfile()
  if (!value || typeof value !== 'object' || Array.isArray(value)) return profile
  for (const key of profileKeys) {
    const field = (value as Record<string, unknown>)[key]
    if (typeof field === 'string') profile[key] = field
  }
  return profile
}
