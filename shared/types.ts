export const profileKeys = ['occupation', 'interests', 'goals', 'preferences'] as const
export type Profile = Record<typeof profileKeys[number], string>
export type User = { id: number; username: string; profile: Profile }
export type Mode = 'input' | 'output'
export type Entry = { id: number; mode: Mode; text: string; createdAt: string }
export type Source = { title: string; url: string }
export type AgentPlan = {
  title: string
  understanding: string
  completed: string[]
  steps: string[]
  body: string
  sources: Source[]
  assumptions: string[]
  nextAction: string
}
export type AgentStatus = 'not_connected' | 'queued' | 'running' | 'waiting_user' | 'ready' | 'failed' | 'cancelled'
export type AgentQuestion = { id: string; text: string }
export type AgentPlanResponse = {
  entryId: number
  taskId: string | null
  status: AgentStatus
  stage: string
  plan: AgentPlan | null
  question: AgentQuestion | null
  message: string
  progress: string[]
}
export type ViewPage<T> = { items: T[]; nextCursor: string | null }
export type ViewUserRecord = {
  id: string
  kind: 'input' | 'output' | 'answer'
  text: string
  createdAt: string
  entryId: number
  taskId: string | null
  question: string | null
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
  return { occupation: '', interests: '', goals: '', preferences: '' }
}
