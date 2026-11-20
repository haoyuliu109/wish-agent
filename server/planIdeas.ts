import type { DatabaseSync } from 'node:sqlite'
import type { PlanIdeaSource } from '../shared/types.ts'
import { workTransaction } from './agent/events.ts'

// Keep source identity after the idea is deleted; plans and conversations survive.
export function migratePlanIdeas(db: DatabaseSync) {
  workTransaction(db, () => {
    db.exec(`CREATE TABLE IF NOT EXISTS plan_idea_sources (
      entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      idea_id TEXT NOT NULL, title TEXT NOT NULL,
      PRIMARY KEY(entry_id,idea_id)
    );`)
    db.exec(`INSERT OR IGNORE INTO plan_idea_sources(entry_id,user_id,idea_id,title)
      SELECT source_entry_id,user_id,id,title FROM ideas WHERE source_entry_id IS NOT NULL`)
    const insert = db.prepare('INSERT OR IGNORE INTO plan_idea_sources(entry_id,user_id,idea_id,title) VALUES(?,?,?,?)')
    for (const row of db.prepare('SELECT user_id,entry_id,payload FROM idea_plan_requests').all()) {
      const payload = JSON.parse(String(row.payload)) as { ids: string[] }
      for (const id of payload.ids) {
        const idea = db.prepare('SELECT title FROM ideas WHERE id=? AND user_id=?').get(id, row.user_id)
        insert.run(row.entry_id, row.user_id, id, idea ? String(idea.title) : '已删除的灵感')
      }
    }
    db.exec(`CREATE TABLE IF NOT EXISTS wish_deletions (
      entry_id INTEGER PRIMARY KEY REFERENCES entries(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL
    ); PRAGMA user_version = 13;`)
  })
}

export function savePlanIdeas(db: DatabaseSync, userId: number, entryId: number, ideas: { id: string; title: string }[]) {
  const insert = db.prepare('INSERT OR IGNORE INTO plan_idea_sources(entry_id,user_id,idea_id,title) VALUES(?,?,?,?)')
  for (const idea of ideas) insert.run(entryId, userId, idea.id, idea.title)
}

export function readPlanIdeas(db: DatabaseSync, userId: number, entryId: number): PlanIdeaSource[] {
  return db.prepare(`SELECT s.idea_id,s.title,i.title AS current_title,i.id AS current_id
    FROM plan_idea_sources s LEFT JOIN ideas i ON i.id=s.idea_id AND i.user_id=s.user_id
    WHERE s.entry_id=? AND s.user_id=? ORDER BY s.rowid`).all(entryId, userId)
    .map(row => ({ id: String(row.idea_id), title: String(row.current_title ?? row.title), deleted: row.current_id === null }))
}
