import type { DatabaseSync } from 'node:sqlite'
import type { WorkEventData, WorkEventKind } from '../../shared/types.ts'

export function migrateWorkEvents(db: DatabaseSync) {
  db.exec(`BEGIN;
    CREATE TABLE IF NOT EXISTS agent_answers (
      task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
      question_id TEXT NOT NULL, question TEXT NOT NULL, answer TEXT NOT NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY(task_id, question_id)
    );
    CREATE TABLE IF NOT EXISTS agent_work_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      data TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS agent_work_events_task ON agent_work_events(task_id, id);
    PRAGMA user_version = 4;
    COMMIT;`)
}

export function appendWorkEvent(db: DatabaseSync, taskId: string, kind: WorkEventKind, data: WorkEventData, time: number) {
  db.prepare('INSERT INTO agent_work_events(task_id, kind, data, created_at) VALUES (?, ?, ?, ?)')
    .run(taskId, kind, JSON.stringify(data), time)
}

// Each task mutation and its audit events commit together. Creation/reply already have outer transactions.
export function workTransaction<T>(db: DatabaseSync, action: () => T): T {
  db.exec('SAVEPOINT work_change')
  try {
    const result = action()
    db.exec('RELEASE work_change')
    return result
  } catch (error) {
    db.exec('ROLLBACK TO work_change; RELEASE work_change')
    throw error
  }
}
