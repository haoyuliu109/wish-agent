import type { DatabaseSync } from 'node:sqlite'
import type { PlanWishSource } from '../shared/types.ts'
import { workTransaction } from './agent/events.ts'

export class WishError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

export function readPlanWish(db: DatabaseSync, userId: number, entryId: number): PlanWishSource | null {
  const row = db.prepare(`SELECT e.text,d.entry_id AS deleted FROM entries e
    LEFT JOIN wish_deletions d ON d.entry_id=e.id AND d.user_id=e.user_id
    WHERE e.id=? AND e.user_id=? AND e.mode='input'
    AND NOT EXISTS (SELECT 1 FROM idea_plan_requests r WHERE r.entry_id=e.id AND r.user_id=e.user_id)`).get(entryId, userId)
  return row ? { entryId, title: String(row.text).slice(0, 80), deleted: row.deleted !== null } : null
}

// Retain the input only as context for saved plans and work history. It is no longer an active wish.
export function markWishDeleted(db: DatabaseSync, userId: number, entryId: number) {
  db.prepare(`INSERT OR IGNORE INTO wish_deletions(entry_id,user_id,created_at)
    SELECT id,user_id,? FROM entries e WHERE id=? AND user_id=? AND mode='input'
    AND NOT EXISTS (SELECT 1 FROM idea_plan_requests r WHERE r.entry_id=e.id AND r.user_id=e.user_id)`)
    .run(Date.now(), entryId, userId)
}

export function removeWish(db: DatabaseSync, userId: number, entryId: number) {
  if (!readPlanWish(db, userId, entryId)) throw new WishError(404, '未找到这条输入愿望。')
  return workTransaction(db, () => {
    const ideaIds = db.prepare('SELECT id FROM ideas WHERE user_id=? AND source_entry_id=?').all(userId, entryId).map(row => String(row.id))
    markWishDeleted(db, userId, entryId)
    db.prepare('DELETE FROM ideas WHERE user_id=? AND source_entry_id=?').run(userId, entryId)
    return { ideaIds }
  })
}
