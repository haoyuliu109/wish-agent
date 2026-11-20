import type { DatabaseSync } from 'node:sqlite'
import type { AgentPlan, HistoricalRecommendation } from '../shared/types.ts'

type Candidate = HistoricalRecommendation & { createdAt: number; lastMentionedAt: number; entries: Set<number> }

// All ranking data comes from committed records. Viewing a recommendation never writes history.
export function historicalRecommendations(db: DatabaseSync, userId: number, now: number): HistoricalRecommendation[] {
  const rows = db.prepare(`WITH candidates AS (
    SELECT 'entry:' || e.id AS id, e.text, e.created_at, e.id AS entry_id
      FROM entries e WHERE e.user_id=? AND e.mode='input'
      AND NOT EXISTS (SELECT 1 FROM wish_deletions d WHERE d.entry_id=e.id AND d.user_id=e.user_id)
      AND NOT EXISTS (SELECT 1 FROM plan_idea_sources s WHERE s.entry_id=e.id AND s.user_id=e.user_id)
      AND NOT EXISTS (SELECT 1 FROM idea_plan_requests r WHERE r.entry_id=e.id AND r.user_id=e.user_id)
    UNION ALL
    SELECT i.id, i.content, COALESCE(e.created_at,i.created_at), s.entry_id
      FROM ideas i JOIN plan_idea_sources s ON s.idea_id=i.id AND s.user_id=i.user_id
      LEFT JOIN entries e ON e.id=i.source_entry_id AND e.user_id=i.user_id
      WHERE i.user_id=?
  ) SELECT c.*, t.id AS task_id FROM candidates c
    JOIN agent_tasks t ON t.entry_id=c.entry_id AND t.user_id=? AND t.status='ready' AND t.plan IS NOT NULL
    WHERE length(trim(json_extract(t.plan,'$.body'))) > 0
    ORDER BY t.updated_at DESC,t.created_at DESC,t.rowid DESC`).all(userId, userId, userId)
  const candidates = new Map<string, Candidate>()
  for (const row of rows) {
    const id = String(row.id), entryId = Number(row.entry_id)
    const existing = candidates.get(id)
    if (existing) { existing.entries.add(entryId); continue }
    candidates.set(id, { id, text: String(row.text), entryId, taskId: String(row.task_id),
      createdAt: Number(row.created_at), lastMentionedAt: Number(row.created_at), entries: new Set([entryId]) })
  }
  if (!candidates.size) return []

  // Only final output plans count as reminders. Input preparation, drafts and failed runs do not.
  const outputs = db.prepare(`SELECT t.plan,t.updated_at FROM agent_tasks t
    JOIN entries e ON e.id=t.entry_id AND e.user_id=t.user_id
    WHERE t.user_id=? AND e.mode='output' AND t.status='ready' AND t.plan IS NOT NULL`).all(userId)
  for (const output of outputs) {
    const plan = JSON.parse(String(output.plan)) as AgentPlan
    const mentioned = new Set(plan.overview?.length
      ? plan.overview.filter(part => part.type === 'plan').map(part => part.entryId)
      : (plan.relatedEntries ?? []).map(part => part.entryId))
    for (const candidate of candidates.values()) {
      if ([...candidate.entries].some(id => mentioned.has(id))) {
        candidate.lastMentionedAt = Math.max(candidate.lastMentionedAt, Number(output.updated_at))
      }
    }
  }
  const score = (item: Candidate) => (now - item.createdAt) * 0.5 + (now - item.lastMentionedAt) * 0.5
  return [...candidates.values()].sort((a, b) => score(b) - score(a) || a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, 3).map(({ id, text, entryId, taskId }) => ({ id, text, entryId, taskId }))
}
