export const ideaRelationTypes = ['similar', 'combines', 'depends_on', 'conflicts'] as const
export type IdeaRelationType = typeof ideaRelationTypes[number]
export const ideaRelationLabels: Record<IdeaRelationType, string> = {
  similar: '主题相近', combines: '可以结合', depends_on: '依赖于', conflicts: '存在冲突',
}
export type Idea = {
  id: string; title: string; content: string; summary: string; tags: string[]
  sourceEntryId: number | null; createdAt: string
  analysis: 'queued' | 'running' | 'ready' | 'failed' | 'not_configured'
  message: string; candidateCount: number
}
export type IdeaEdge = {
  id: string; source: string; target: string; type: IdeaRelationType; reason: string
  status: 'suggested' | 'confirmed'; createdAt: string
}
export type IdeaGraph = { ideas: Idea[]; edges: IdeaEdge[]; modelConfigured: boolean }
