import type { DatabaseSync } from 'node:sqlite'
import type { AgentPlan, AgentQuestion, AgentStatus, Source, ViewAgentRun, ViewAgentRunDetail, ViewPage, ViewUserRecord, ViewWorkEvent } from '../shared/types.ts'
import { TaskError } from './agent/tasks.ts'
import type { MemoryService } from './agent/memory.ts'
import type { createBatchService } from './batches.ts'
import { readPlanIdeas } from './planIdeas.ts'
import { readPlanWish } from './wishes.ts'

type RunRow = {
  id: string; entry_id: number; text: string; status: AgentStatus; stage: string; message: string
  plan: string | null; question: string | null; progress: string; sources: string
  created_at: number; updated_at: number
}
const iso = (time: number) => new Date(time).toISOString()
function cursor(value: unknown): [number, string] | null {
  if (value === undefined) return null
  if (typeof value !== 'string' || value.length > 2000 || !/^[\w-]+$/.test(value)) throw new TaskError(400, '分页位置无效，请刷新记录。')
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString())
    if (Array.isArray(parsed) && parsed.length === 2 && Number.isSafeInteger(parsed[0]) && typeof parsed[1] === 'string') return parsed as [number, string]
  } catch { /* Invalid cursor is a client error. */ }
  throw new TaskError(400, '分页位置无效，请刷新记录。')
}
function page<T extends { key: string; created_at: number }, R>(rows: T[], map: (row: T) => R): ViewPage<R> {
  const items = rows.slice(0, 20)
  const last = items.at(-1)
  return { items: items.map(map), nextCursor: rows.length > 20 && last ? Buffer.from(JSON.stringify([last.created_at, last.key])).toString('base64url') : null }
}
function summary(row: RunRow): ViewAgentRun {
  const plan = row.plan ? JSON.parse(row.plan) as AgentPlan : null
  const progress = JSON.parse(row.progress) as string[]
  return { taskId: row.id, entryId: row.entry_id, input: row.text, status: row.status, stage: row.stage,
    createdAt: iso(row.created_at), updatedAt: iso(row.updated_at), summary: (plan?.understanding || progress.at(-1) || row.message || row.stage).slice(0, 500) }
}

export function createViewService(db: DatabaseSync, memory?: MemoryService, batches?: ReturnType<typeof createBatchService>) {
  return {
    users(userId: number, value: unknown): ViewPage<ViewUserRecord> {
      const after = cursor(value)
      type UserRow = { key: string; kind: ViewUserRecord['kind']; text: string; created_at: number; entry_id: number | null; task_id: string | null; question: string | null; batch_id: string | null }
      const rows = db.prepare(`WITH records AS (
        SELECT 'entry:' || e.id AS key, e.mode AS kind, e.text, e.created_at, e.id AS entry_id,
          (SELECT id FROM agent_tasks WHERE entry_id = e.id AND user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1) AS task_id, NULL AS question, NULL AS batch_id
          FROM entries e WHERE e.user_id = ?
          AND NOT EXISTS (SELECT 1 FROM wish_deletions d WHERE d.entry_id=e.id AND d.user_id=e.user_id)
        UNION ALL
        SELECT 'answer:' || a.task_id || ':' || a.question_id, 'answer', a.answer, a.created_at, t.entry_id, t.id, a.question, NULL
          FROM agent_answers a JOIN agent_tasks t ON t.id = a.task_id WHERE t.user_id = ?
        UNION ALL
        SELECT 'batch:' || b.id, 'batch', b.text, b.created_at, NULL, NULL, NULL, b.id FROM wish_batches b WHERE b.user_id = ?
      ) SELECT * FROM records WHERE (? IS NULL OR created_at < ? OR (created_at = ? AND key < ?))
        ORDER BY created_at DESC, key DESC LIMIT 21`).all(userId, userId, userId, userId, after?.[0] ?? null, after?.[0] ?? null, after?.[0] ?? null, after?.[1] ?? null) as UserRow[]
      return page(rows, row => ({ id: row.key, kind: row.kind, text: row.text, createdAt: iso(row.created_at), entryId: row.entry_id, taskId: row.task_id, question: row.question,
        ...(row.kind === 'input' && row.entry_id ? { sourceWish: readPlanWish(db, userId, row.entry_id) } : {}),
        ...(row.batch_id && batches ? { batch: batches.get(row.batch_id, userId) } : {}) }))
    },
    runs(userId: number, value: unknown): ViewPage<ViewAgentRun> {
      const after = cursor(value)
      const rows = db.prepare(`SELECT t.*, t.id AS key, e.text FROM agent_tasks t JOIN entries e ON e.id = t.entry_id
        WHERE t.user_id = ? AND (? IS NULL OR t.created_at < ? OR (t.created_at = ? AND t.id < ?))
        ORDER BY t.created_at DESC, t.id DESC LIMIT 21`).all(userId, after?.[0] ?? null, after?.[0] ?? null, after?.[0] ?? null, after?.[1] ?? null) as (RunRow & { key: string })[]
      return page(rows, summary)
    },
    detail(userId: number, taskId: string): ViewAgentRunDetail {
      const row = db.prepare('SELECT t.*, e.text FROM agent_tasks t JOIN entries e ON e.id = t.entry_id WHERE t.id = ? AND t.user_id = ?').get(taskId, userId) as RunRow | undefined
      if (!row) throw new TaskError(404, '未找到这条 Agent 记录。')
      const events = db.prepare('SELECT id, kind, data, created_at FROM agent_work_events WHERE task_id = ? ORDER BY id').all(taskId)
        .map(event => ({ id: Number(event.id), kind: event.kind, data: JSON.parse(event.data as string), createdAt: iso(Number(event.created_at)) })) as ViewWorkEvent[]
      const answers = db.prepare('SELECT question, answer, created_at FROM agent_answers WHERE task_id = ? ORDER BY created_at, question_id').all(taskId)
        .map(answer => ({ question: answer.question as string, answer: answer.answer as string, createdAt: iso(Number(answer.created_at)) }))
      const plan = row.plan ? JSON.parse(row.plan) as AgentPlan : null
      for (const event of events) if (event.data.plan && memory) event.data.plan = memory.references(userId, event.data.plan)!
      return { ...summary(row), sourceIdeas: readPlanIdeas(db, userId, row.entry_id), sourceWish: readPlanWish(db, userId, row.entry_id), plan: memory?.references(userId, plan) ?? plan,
        question: row.question ? JSON.parse(row.question) as AgentQuestion : null, message: row.message,
        progress: JSON.parse(row.progress) as string[], sources: JSON.parse(row.sources) as Source[], answers, events,
        legacy: !events.some(event => event.kind === 'created') }
    },
  }
}
