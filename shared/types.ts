export const profileKeys = ['occupation', 'interests', 'goals', 'preferences'] as const
export type Profile = Record<typeof profileKeys[number], string>
export type User = { id: number; username: string; profile: Profile }
export type Mode = 'input' | 'output'
export type Entry = { id: number; mode: Mode; text: string; createdAt: string }
export type AgentPlan = { title: string; steps: string[] }
export type AgentPlanResponse =
  | { entryId: number; status: 'not_connected' | 'pending'; plan: null }
  | { entryId: number; status: 'ready'; plan: AgentPlan }
  | { entryId: number; status: 'failed'; plan: null; message: string }
export function emptyProfile(): Profile {
  return { occupation: '', interests: '', goals: '', preferences: '' }
}
