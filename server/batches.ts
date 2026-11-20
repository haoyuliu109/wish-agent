import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { AgentPlanResponse, AgentStatus, Profile, WishBatch, WishBatchStatus, WishProgress, WishStepStatus } from '../shared/types.ts'
import type { MemoryService } from './agent/memory.ts'
import { TaskError } from './agent/tasks.ts'
import { workTransaction } from './agent/events.ts'
import { wishesSchema, sourcedWishesSchema, type WishRecognizer } from './agent/recognition.ts'
import { defaultTimeouts } from '../shared/timeouts.ts'
import { parseIdeaBlocks, removeIdeaMarkers } from '../shared/ideaMarkers.ts'
import type { createIdeaService } from './ideas.ts'

type BatchRow = { id: string; user_id: number; request_id: string; text: string; status: WishBatchStatus;
  error: string; profile: string; created_at: number; profile_step: WishStepStatus; memory_error: string; has_idea_markers: number }
export function migrateIdeaMarkers(db: DatabaseSync) {
  workTransaction(db, () => {
    const batchColumns = db.prepare('PRAGMA table_info(wish_batches)').all().map(row => row.name)
    const entryColumns = db.prepare('PRAGMA table_info(wish_batch_entries)').all().map(row => row.name)
    if (!batchColumns.includes('has_idea_markers')) db.exec('ALTER TABLE wish_batches ADD COLUMN has_idea_markers INTEGER NOT NULL DEFAULT 0 CHECK(has_idea_markers IN (0,1))')
    if (!entryColumns.includes('is_idea')) db.exec('ALTER TABLE wish_batch_entries ADD COLUMN is_idea INTEGER NOT NULL DEFAULT 0 CHECK(is_idea IN (0,1))')
    if (Number(db.prepare('PRAGMA user_version').get()!.user_version) < 10) db.exec('PRAGMA user_version = 10')
  })
}
export function migrateBatchProgress(db: DatabaseSync) {
  workTransaction(db, () => {
    const columns = db.prepare('PRAGMA table_info(wish_batches)').all().map(row => row.name)
    if (!columns.includes('profile_step')) db.exec("ALTER TABLE wish_batches ADD COLUMN profile_step TEXT NOT NULL DEFAULT 'skipped'")
    if (!columns.includes('memory_error')) db.exec("ALTER TABLE wish_batches ADD COLUMN memory_error TEXT NOT NULL DEFAULT ''")
    if (Number(db.prepare('PRAGMA user_version').get()!.user_version) < 7) db.exec('PRAGMA user_version = 7')
  })
}
export function migrateBatches(db: DatabaseSync) {
  db.exec(`BEGIN;
    CREATE TABLE IF NOT EXISTS wish_batches (
      id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      request_id TEXT NOT NULL, text TEXT NOT NULL, profile TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('queued','recognizing','ready','failed','not_connected')),
      error TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, UNIQUE(user_id, request_id)
    );
    CREATE TABLE IF NOT EXISTS wish_batch_entries (
      batch_id TEXT NOT NULL REFERENCES wish_batches(id) ON DELETE CASCADE,
      entry_id INTEGER NOT NULL UNIQUE REFERENCES entries(id) ON DELETE CASCADE,
      position INTEGER NOT NULL, PRIMARY KEY(batch_id, position)
    );
    CREATE INDEX IF NOT EXISTS wish_batches_owner ON wish_batches(user_id, created_at DESC);
    PRAGMA user_version = 5;
    COMMIT;`)
}

export function createBatchService(db: DatabaseSync, options: {
  recognizer?: WishRecognizer; now?: () => number; timeoutMs?: number;
  memory?: MemoryService
  ideas?: Pick<ReturnType<typeof createIdeaService>, 'importEntry' | 'ensureCollection'>
  tasks: { create(entryId: number, userId: number, profile: Profile): void; kick(): void; get?(entryId: number, userId: number): AgentPlanResponse }
}) {
  const now = options.now ?? Date.now
  migrateBatchProgress(db)
  migrateIdeaMarkers(db)
  let stopping = false
  let scheduled: ReturnType<typeof setTimeout> | undefined
  let running: { controller: AbortController; promise: Promise<void> } | undefined
  db.prepare("UPDATE wish_batches SET status = 'queued' WHERE status = 'recognizing'").run()
  db.prepare("UPDATE wish_batches SET profile_step = 'pending' WHERE profile_step = 'running'").run()
  if (!options.recognizer) db.prepare("UPDATE wish_batches SET status = 'not_connected', profile_step = 'skipped' WHERE status = 'queued'").run()
  function owned(id: string, userId: number) {
    const row = db.prepare('SELECT * FROM wish_batches WHERE id = ? AND user_id = ?').get(id, userId) as BatchRow | undefined
    if (!row) throw new TaskError(404, '未找到这批愿望。')
    return row
  }
  function response(row: BatchRow): WishBatch {
    const entries = db.prepare(`SELECT e.*, b.is_idea,
      ${options.ideas ? 'i.id AS idea_id,i.analysis AS idea_analysis' : 'NULL AS idea_id,NULL AS idea_analysis'},
      (SELECT status FROM agent_tasks t WHERE t.entry_id=e.id AND t.user_id=e.user_id ORDER BY t.created_at DESC,t.rowid DESC LIMIT 1) AS agent_status
      FROM wish_batch_entries b JOIN entries e ON e.id = b.entry_id
      ${options.ideas ? 'LEFT JOIN ideas i ON i.source_entry_id=e.id AND i.user_id=e.user_id' : ''}
      WHERE b.batch_id = ? AND e.user_id = ? ORDER BY b.position`).all(row.id, row.user_id)
    const states = entries.map(entry => options.tasks.get?.(Number(entry.id), row.user_id).status ?? String(entry.agent_status ?? 'not_connected'))
    const planning: WishStepStatus = row.status !== 'ready' ? (['failed', 'not_connected'].includes(row.status) ? 'skipped' : 'pending')
      : !states.length ? 'skipped' : states.some(state => state === 'running') ? 'running'
      : states.some(state => state === 'queued' || state === 'waiting_user') ? 'pending'
      : states.every(state => state === 'ready') ? 'done' : 'failed'
    const steps: WishProgress = { save: 'done', split: row.status === 'ready' ? 'done' : row.status === 'recognizing' ? 'running'
      : row.status === 'queued' ? 'pending' : 'failed', plan: planning, profile: row.profile_step }
    return { id: row.id, requestId: row.request_id, text: row.text, status: row.status, error: row.error,
      steps, processing: Object.values(steps).some(step => step === 'pending' || step === 'running'), memoryError: row.memory_error,
      createdAt: new Date(row.created_at).toISOString(), entries: entries.map(e => ({ id: Number(e.id), mode: 'input',
        text: String(e.text), createdAt: new Date(Number(e.created_at)).toISOString(), agentStatus: String(e.agent_status ?? 'not_connected') as AgentStatus,
        isIdea: !!e.is_idea, ideaId: e.idea_id ? String(e.idea_id) : null,
        ideaAnalysis: e.idea_analysis as WishBatch['entries'][number]['ideaAnalysis'] ?? null })) }
  }
  function get(id: string, userId: number) { return response(owned(id, userId)) }
  function list(userId: number, before?: unknown): { batches: WishBatch[]; nextCursor: string | null } {
    let boundary: BatchRow | undefined
    if (before !== undefined) {
      if (typeof before !== 'string') throw new TaskError(400, '分页位置无效。')
      boundary = owned(before, userId)
    }
    const rows = db.prepare(`SELECT * FROM wish_batches WHERE user_id = ? AND
      (? IS NULL OR created_at < ? OR (created_at = ? AND rowid < (SELECT rowid FROM wish_batches WHERE id = ?)))
      ORDER BY created_at DESC, rowid DESC LIMIT 21`).all(userId, boundary?.id ?? null,
      boundary?.created_at ?? null, boundary?.created_at ?? null, boundary?.id ?? null) as BatchRow[]
    return { batches: rows.slice(0, 20).map(response), nextCursor: rows.length > 20 ? rows[19]!.id : null }
  }
  function create(userId: number, text: unknown, requestId: unknown, profile: Profile) {
    if (typeof text !== 'string' || !text.trim() || text.length > 2000) throw new TaskError(400, '愿望原文需为 1–2000 字。')
    if (typeof requestId !== 'string' || !/^[\w-]{8,100}$/.test(requestId)) throw new TaskError(400, '请求编号无效。')
    const previous = db.prepare('SELECT * FROM wish_batches WHERE user_id = ? AND request_id = ?').get(userId, requestId) as BatchRow | undefined
    if (previous) {
      if (previous.text !== text.trim()) throw new TaskError(409, '请求编号已用于另一批愿望。')
      return response(previous)
    }
    let hasIdeaMarkers: boolean
    try { hasIdeaMarkers = parseIdeaBlocks(text).some(block => block.isIdea) }
    catch (error) { throw new TaskError(400, error instanceof Error ? error.message : '灵感标记格式不正确。') }
    const current = db.prepare('SELECT * FROM wish_batches WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(userId) as BatchRow | undefined
    if (current && response(current).processing) throw new TaskError(409, '本次愿望仍在处理中，请完成后再提交。')
    const id = randomUUID()
    db.prepare(`INSERT INTO wish_batches(id,user_id,request_id,text,profile,status,created_at,profile_step,has_idea_markers) VALUES(?,?,?,?,?,?,?,?,?)`)
      .run(id, userId, requestId, text.trim(), JSON.stringify(profile), options.recognizer ? 'queued' : 'not_connected', now(), options.recognizer ? 'pending' : 'skipped', hasIdeaMarkers ? 1 : 0)
    kick()
    return get(id, userId)
  }
  function retry(id: string, userId: number) {
    const row = owned(id, userId)
    if (row.status === 'ready' && row.profile_step === 'failed') {
      db.prepare("UPDATE wish_batches SET profile_step = 'pending', memory_error = '' WHERE id = ?").run(id)
      kick()
      return get(id, userId)
    }
    if (!['failed', 'not_connected'].includes(row.status)) return response(row)
    if (!options.recognizer) throw new TaskError(503, '识别模型尚未配置，原文已保留。')
    db.prepare("UPDATE wish_batches SET status = 'queued', error = '', profile_step = 'pending' WHERE id = ?").run(id)
    kick()
    return get(id, userId)
  }
  async function execute(row: BatchRow, controller: AbortController) {
    if (row.status === 'ready') { await processProfile(row, controller); return }
    const timer = setTimeout(() => controller.abort(new Error('timeout')), options.timeoutMs ?? defaultTimeouts.recognition)
    try {
      const aborted = new Promise<never>((_resolve, reject) => {
        controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true })
      })
      const blocks = row.has_idea_markers ? parseIdeaBlocks(row.text) : []
      if (row.has_idea_markers && (!options.recognizer?.recognizeBlocks || !options.ideas)) throw new TaskError(503, '灵感收录服务尚未就绪，原文已保留，请更新后端后重试。')
      const raw = await Promise.race([row.has_idea_markers
        ? options.recognizer!.recognizeBlocks!(blocks, controller.signal)
        : options.recognizer!.recognize(row.text, controller.signal), aborted])
      controller.signal.throwIfAborted()
      const invalid = () => new TaskError(422, Array.isArray(raw) && raw.length > 30
        ? '识别到超过 30 个愿望，请分批输入；原文已保留。' : '未识别到有效愿望，或识别结果格式不完整；请检查原文后重试。')
      let wishes: { text: string; isIdea: boolean; collectionName?: string }[]
      if (row.has_idea_markers) {
        const result = sourcedWishesSchema.safeParse({ wishes: raw })
        if (!result.success) throw invalid()
        if (result.data.wishes.some(wish => !blocks.some(block => block.id === wish.sourceBlockId)) ||
          blocks.some(block => block.isIdea && !result.data.wishes.some(wish => wish.sourceBlockId === block.id))) {
          throw new TaskError(422, '识别结果的来源段落不完整或无效，未收录任何灵感；原文已保留，可以重试。')
        }
        wishes = result.data.wishes.sort((a, b) => a.sourceBlockId - b.sourceBlockId).map(wish => ({
          text: removeIdeaMarkers(wish.text), isIdea: blocks[wish.sourceBlockId]!.isIdea,
          collectionName: blocks[wish.sourceBlockId]!.collectionName,
        }))
        if (!wishesSchema.safeParse({ wishes: wishes.map(wish => wish.text) }).success) throw invalid()
      } else {
        const result = wishesSchema.safeParse({ wishes: raw })
        if (!result.success) throw invalid()
        wishes = result.data.wishes.map(text => ({ text, isIdea: false }))
      }
      workTransaction(db, () => {
        for (const [position, { text, isIdea, collectionName }] of wishes.entries()) {
          const entry = db.prepare("INSERT INTO entries(user_id,mode,text,created_at) VALUES(?,'input',?,?)").run(row.user_id, text, now())
          const entryId = Number(entry.lastInsertRowid)
          db.prepare('INSERT INTO wish_batch_entries(batch_id,entry_id,position,is_idea) VALUES(?,?,?,?)').run(row.id, entryId, position, isIdea ? 1 : 0)
          options.tasks.create(entryId, row.user_id, JSON.parse(row.profile) as Profile)
          if (isIdea) {
            const collectionId = collectionName === undefined ? null : options.ideas!.ensureCollection(row.user_id, collectionName).id
            options.ideas!.importEntry(row.user_id, { entryId, collectionId })
          }
        }
        db.prepare("UPDATE wish_batches SET status = 'ready', error = '' WHERE id = ?").run(row.id)
      })
      options.tasks.kick()
      clearTimeout(timer)
      await processProfile(row, controller)
    } catch (error) {
      db.prepare('UPDATE wish_batches SET status = ?, error = ?, profile_step = ? WHERE id = ?').run(stopping ? 'queued' : 'failed',
        stopping ? '' : error instanceof TaskError ? error.message : controller.signal.aborted
          ? '识别超时，原文已保留，可以重试。' : '愿望识别失败，原文已保留，可以重试。', stopping ? 'pending' : 'skipped', row.id)
    } finally { clearTimeout(timer); running = undefined; kick() }
  }
  async function processProfile(row: BatchRow, controller: AbortController) {
    db.prepare("UPDATE wish_batches SET profile_step = 'running' WHERE id = ?").run(row.id)
    try {
      const result = await options.memory?.prepare(row.user_id, 'batch:' + row.id, row.text, true, controller.signal)
      controller.signal.throwIfAborted()
      const failed = !result || result.status.load === 'failed' || result.status.save === 'failed'
      db.prepare('UPDATE wish_batches SET profile_step = ?, memory_error = ? WHERE id = ?')
        .run(failed ? 'failed' : 'done', failed ? (result?.status.error?.message ?? '画像服务不可用，请检查后端配置后重试。') + '已有愿望和计划保留。' : '', row.id)
    } catch {
      db.prepare('UPDATE wish_batches SET profile_step = ?, memory_error = ? WHERE id = ?')
        .run(stopping ? 'pending' : 'failed', stopping ? '' : '画像处理中断；已有愿望和计划保留。', row.id)
    } finally {
      options.tasks.kick()
      if (row.status === 'ready') { running = undefined; kick() }
    }
  }
  function kick() {
    if (stopping || running || scheduled) return
    scheduled = setTimeout(() => {
      scheduled = undefined
      const row = db.prepare("SELECT * FROM wish_batches WHERE status = 'queued' OR (status = 'ready' AND profile_step = 'pending') ORDER BY created_at,rowid LIMIT 1").get() as BatchRow | undefined
      if (!row || stopping) return
      if (row.status === 'queued') db.prepare("UPDATE wish_batches SET status = 'recognizing' WHERE id = ?").run(row.id)
      const controller = new AbortController()
      running = { controller, promise: Promise.resolve().then(() => execute(row, controller)) }
    }, 0)
  }
  kick()
  return { create, get, list, retry, async close() {
    stopping = true
    if (scheduled) clearTimeout(scheduled)
    running?.controller.abort(new Error('stopping'))
    await running?.promise
  } }
}
