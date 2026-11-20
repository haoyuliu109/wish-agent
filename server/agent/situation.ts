import type { DatabaseSync } from 'node:sqlite'
import type { AgentPlan, Profile } from '../../shared/types.ts'
import type { SituationContext } from './contracts.ts'
import { TaskError } from './tasks.ts'

export type TaskProfile = Profile | { profile: Profile; situation: SituationContext }

export function wishMemory(db: DatabaseSync, userId: number) {
  return {
    search(query: string, before?: number) {
      const terms = query.trim().split(/\s+/u).filter(Boolean).slice(0, 8)
      const where = terms.length ? ' AND (' + terms.map(() => "instr(lower(e.text), lower(?)) > 0").join(' OR ') + ')' : ''
      const rows = db.prepare(`SELECT e.id,e.text,
        (SELECT status FROM agent_tasks WHERE entry_id=e.id AND user_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1) AS status
        FROM entries e WHERE e.user_id=? AND e.mode='input' AND e.id < ?
        AND NOT EXISTS (SELECT 1 FROM wish_deletions d WHERE d.entry_id=e.id AND d.user_id=e.user_id)
        ${where} ORDER BY e.id DESC LIMIT 21`)
        .all(userId, userId, before ?? Number.MAX_SAFE_INTEGER, ...terms)
      return { wishes: rows.slice(0, 20).map(row => ({ entryId: Number(row.id), text: String(row.text), status: String(row.status ?? 'not_connected') })),
        nextCursor: rows.length > 20 ? Number(rows[19]!.id) : null }
    },
    read(entryId: number): SituationContext['wishes'][number] {
      const entry = db.prepare(`SELECT text FROM entries e WHERE id=? AND user_id=? AND mode='input'
        AND NOT EXISTS (SELECT 1 FROM wish_deletions d WHERE d.entry_id=e.id AND d.user_id=e.user_id)`).get(entryId, userId)
      if (!entry) throw new TaskError(404, '未找到这条历史愿望。')
      const latest = db.prepare('SELECT status FROM agent_tasks WHERE entry_id=? AND user_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1').get(entryId, userId)
      const saved = db.prepare('SELECT id, plan FROM agent_tasks WHERE entry_id=? AND user_id=? AND plan IS NOT NULL ORDER BY created_at DESC,rowid DESC LIMIT 1').get(entryId, userId)
      return { entryId, text: String(entry.text), status: String(latest?.status ?? 'not_connected'),
        plan: saved ? JSON.parse(String(saved.plan)) as AgentPlan : null, savedTaskId: saved ? String(saved.id) : undefined }
    },
  }
}

export function situationSnapshot(db: DatabaseSync, userId: number): SituationContext {
  const total = db.prepare(`SELECT COUNT(*) AS count FROM entries e WHERE user_id = ? AND mode = 'input'
    AND NOT EXISTS (SELECT 1 FROM wish_deletions d WHERE d.entry_id=e.id AND d.user_id=e.user_id)`).get(userId)!
  const rows = db.prepare(`SELECT e.id, e.text, t.status, t.plan FROM entries e
    LEFT JOIN agent_tasks t ON t.id = (SELECT id FROM agent_tasks WHERE entry_id = e.id AND user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1)
    WHERE e.user_id = ? AND e.mode = 'input'
    AND NOT EXISTS (SELECT 1 FROM wish_deletions d WHERE d.entry_id=e.id AND d.user_id=e.user_id)
    ORDER BY e.created_at DESC, e.id DESC LIMIT 20`).all(userId, userId)
  return { totalWishes: Number(total.count), wishes: rows.map(row => {
    const plan = row.plan ? JSON.parse(String(row.plan)) as AgentPlan : null
    return { entryId: Number(row.id), text: String(row.text), status: String(row.status ?? 'not_connected'),
      plan: plan ? { ...plan, understanding: plan.understanding.slice(0, 500), body: plan.body.slice(0, 1200),
        steps: plan.steps.slice(0, 4), completed: plan.completed.slice(0, 3), sources: plan.sources.slice(0, 5),
        assumptions: plan.assumptions.slice(0, 3), nextAction: plan.nextAction.slice(0, 400) } : null }
  }) }
}

export function noMatchingPlan(hasWishes: boolean): AgentPlan {
  return {
    overview: [{ type: 'text', text: hasWishes ? '暂时没有找到适合当前情境的已保存计划。' : '还没有已保存的愿望，可以先记下想做的事。' }],
    title: hasWishes ? '暂时没有适合当前情境的愿望' : '先记下一个想做的愿望',
    understanding: hasWishes ? '当前情境已保存，本次未找到合适的历史愿望。' : '当前情境已保存，但账号里还没有输入愿望。',
    completed: [hasWishes ? '已检查本次提供的历史愿望' : '已检查当前账号的愿望记录'],
    steps: [hasWishes ? '补充可用时间、所在地点或想做的事情，再试一次。' : '切换到输入，记下一个想做的愿望。'],
    body: hasWishes ? '没有为了凑数推荐不相关的愿望。你可以补充当前情境，或先记下另一件想做的事。'
      : '切换到“输入”记下想做的事，再回到“输出”描述当前情境，就能结合历史愿望安排行动。',
    sources: [], assumptions: [], relatedEntries: [], nextAction: hasWishes ? '补充当前情境，或记录一个新的愿望。' : '先在输入模式保存一个愿望。',
  }
}
