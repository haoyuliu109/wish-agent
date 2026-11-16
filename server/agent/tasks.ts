import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { AgentPlan, AgentPlanResponse, AgentQuestion, AgentStatus, Profile, Source } from '../../shared/types.ts'
import { AgentError, type AgentExecutor, type AgentInput, type AgentUpdate, type Usage } from './contracts.ts'
import { appendWorkEvent, workTransaction } from './events.ts'

type TaskRow = {
  id: string; entry_id: number; user_id: number; status: AgentStatus; stage: string; message: string
  profile: string; plan: string | null; question: string | null; reply: string | null
  progress: string; sources: string; usage: string
}
export class TaskError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}
export function migrateTasks(db: DatabaseSync) {
  db.exec(`BEGIN;
    CREATE TABLE IF NOT EXISTS agent_tasks (
      id TEXT PRIMARY KEY, entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK(status IN ('not_connected','queued','running','waiting_user','ready','failed','cancelled')),
      stage TEXT NOT NULL, message TEXT NOT NULL DEFAULT '', profile TEXT NOT NULL,
      plan TEXT, question TEXT, reply TEXT, progress TEXT NOT NULL DEFAULT '[]',
      sources TEXT NOT NULL DEFAULT '[]', usage TEXT NOT NULL DEFAULT '{"model":0,"web":0}',
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS agent_tasks_entry ON agent_tasks(entry_id, created_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS agent_tasks_active ON agent_tasks(entry_id)
      WHERE status IN ('queued','running','waiting_user');
    CREATE TABLE IF NOT EXISTS agent_answers (
      task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
      question_id TEXT NOT NULL, question TEXT NOT NULL, answer TEXT NOT NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY(task_id, question_id)
    );
    PRAGMA user_version = 2;
    COMMIT;`)
}
const parse = <T>(text: string): T => JSON.parse(text) as T
const activeStatuses = new Set<AgentStatus>(['queued', 'running', 'waiting_user'])

export function createTaskService(db: DatabaseSync, options: {
  executor?: AgentExecutor
  timeoutMs?: number
  concurrency?: number
  maxModelCalls?: number
  maxWebCalls?: number
  now?: () => number
} = {}) {
  const executor = options.executor
  const now = options.now ?? Date.now
  const running = new Map<string, { controller: AbortController; promise: Promise<void> }>()
  let stopping = false
  let scheduled: ReturnType<typeof setTimeout> | undefined
  workTransaction(db, () => {
    const interrupted = db.prepare("SELECT id FROM agent_tasks WHERE status = 'running'").all()
    db.prepare("UPDATE agent_tasks SET status = 'queued', stage = '服务重启，等待继续准备', updated_at = ? WHERE status = 'running'").run(now())
    for (const row of interrupted) appendWorkEvent(db, String(row.id), 'status', { status: 'queued', stage: '服务重启，等待继续准备' }, now())
  })

  function latest(entryId: number) {
    return db.prepare('SELECT * FROM agent_tasks WHERE entry_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(entryId) as TaskRow | undefined
  }
  function owned(entryId: number, userId: number) {
    const entry = db.prepare("SELECT text FROM entries WHERE id = ? AND user_id = ? AND mode = 'input'").get(entryId, userId)
    if (!entry) throw new TaskError(404, '未找到这条愿望。')
    return entry.text as string
  }
  function response(entryId: number, row = latest(entryId)): AgentPlanResponse {
    return {
      entryId, taskId: row?.id ?? null,
      status: !executor && (!row || activeStatuses.has(row.status)) ? 'not_connected' : row?.status ?? 'not_connected',
      stage: row?.stage ?? '尚未启动准备',
      message: !executor ? '模型或搜索服务尚未配置，愿望和已有成果已保留。' : row?.message ?? '',
      plan: row?.plan ? parse<AgentPlan>(row.plan) : null,
      question: row?.question ? parse<AgentQuestion>(row.question) : null,
      progress: row ? parse<string[]>(row.progress) : [],
    }
  }
  function get(entryId: number, userId: number) { owned(entryId, userId); return response(entryId) }
  function create(entryId: number, userId: number, profile: Profile) {
    const id = randomUUID()
    workTransaction(db, () => {
      db.prepare(`INSERT INTO agent_tasks(id, entry_id, user_id, status, stage, profile, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, entryId, userId, executor ? 'queued' : 'not_connected', executor ? '等待开始准备' : '服务尚未配置', JSON.stringify(profile), now(), now())
      appendWorkEvent(db, id, 'created', { status: executor ? 'queued' : 'not_connected', stage: executor ? '等待开始准备' : '服务尚未配置' }, now())
    })
  }
  function run(entryId: number, userId: number, profile: Profile, expectedTaskId: unknown) {
    owned(entryId, userId)
    const row = latest(entryId)
    if (row && activeStatuses.has(row.status)) return response(entryId, row)
    if ((row?.id ?? null) !== expectedTaskId) throw new TaskError(409, '任务已更新，请刷新后再试。')
    if (!executor) throw new TaskError(503, '请先在服务端配置模型与搜索服务。')
    create(entryId, userId, profile)
    kick()
    return response(entryId)
  }
  function reply(entryId: number, userId: number, taskId: unknown, questionId: unknown, text: unknown) {
    owned(entryId, userId)
    if (typeof text !== 'string' || !text.trim() || text.length > 4000) throw new TaskError(400, '补充回答需为 1–4000 字。')
    const row = latest(entryId)
    if (!row || row.id !== taskId || row.status !== 'waiting_user' || !row.question || parse<AgentQuestion>(row.question).id !== questionId) {
      throw new TaskError(409, '这个问题已处理或任务已更新，请刷新后再试。')
    }
    if (!executor) throw new TaskError(503, '模型或搜索服务尚未配置，回答尚未提交。')
    db.exec('BEGIN')
    try {
      db.prepare('INSERT INTO agent_answers VALUES (?, ?, ?, ?, ?)').run(row.id, String(questionId), parse<AgentQuestion>(row.question).text, text.trim(), now())
      db.prepare(`UPDATE agent_tasks SET status = 'queued', stage = '已收到回答，等待继续', reply = ?, usage = ?, updated_at = ? WHERE id = ?`)
        .run(JSON.stringify({ questionId, text: text.trim() }), JSON.stringify({ model: 0, web: 0 }), now(), row.id)
      appendWorkEvent(db, row.id, 'answer', { question: parse<AgentQuestion>(row.question), answer: text.trim() }, now())
      appendWorkEvent(db, row.id, 'status', { status: 'queued', stage: '已收到回答，等待继续' }, now())
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }
    kick()
    return response(entryId)
  }
  function cancel(entryId: number, userId: number, taskId: unknown) {
    owned(entryId, userId)
    const row = latest(entryId)
    if (!row || row.id !== taskId) throw new TaskError(409, '任务已更新，请刷新后再试。')
    if (activeStatuses.has(row.status)) {
      workTransaction(db, () => {
        db.prepare("UPDATE agent_tasks SET status = 'cancelled', stage = '准备已取消', updated_at = ? WHERE id = ?").run(now(), row.id)
        appendWorkEvent(db, row.id, 'status', { status: 'cancelled', stage: '准备已取消' }, now())
      })
      running.get(row.id)?.controller.abort(new AgentError('准备已取消。'))
    }
    return response(entryId)
  }
  function update(id: string, signal: AbortSignal, event: AgentUpdate) {
    signal.throwIfAborted()
    const row = db.prepare("SELECT * FROM agent_tasks WHERE id = ? AND status = 'running'").get(id) as TaskRow | undefined
    if (!row) throw new AgentError('任务已停止。')
    const usage = parse<Usage>(row.usage)
    if (event.consume) {
      usage[event.consume]++
      const max = event.consume === 'model' ? options.maxModelCalls ?? 12 : options.maxWebCalls ?? 8
      if (usage[event.consume] > max) throw new AgentError('已达到本轮' + (event.consume === 'model' ? '模型' : '联网') + '调用上限，已有成果已保留。')
    }
    const progress = parse<string[]>(row.progress)
    const changedNote = event.note && progress.at(-1) !== event.note.slice(0, 300)
    if (changedNote) progress.push(event.note!.slice(0, 300))
    const sources = parse<Source[]>(row.sources)
    const newSource = event.source && !sources.some(source => source.url === event.source!.url)
    if (event.source && !sources.some(source => source.url === event.source!.url)) sources.push(event.source)
    workTransaction(db, () => {
      db.prepare(`UPDATE agent_tasks SET stage = ?, progress = ?, plan = ?, sources = ?, usage = ?, updated_at = ? WHERE id = ?`)
        .run(event.stage ?? row.stage, JSON.stringify(progress.slice(-50)), event.plan ? JSON.stringify(event.plan) : row.plan,
          JSON.stringify(sources), JSON.stringify(usage), now(), id)
      if (changedNote || (event.stage && event.stage !== row.stage)) appendWorkEvent(db, id, 'progress', { stage: event.stage ?? row.stage, note: changedNote ? event.note!.slice(0, 300) : undefined }, now())
      if (newSource) appendWorkEvent(db, id, 'source', { source: event.source }, now())
      if (event.plan && JSON.stringify(event.plan) !== row.plan) appendWorkEvent(db, id, 'plan', { plan: event.plan }, now())
    })
  }
  async function execute(row: TaskRow, controller: AbortController) {
    const signal = controller.signal
    const timer = setTimeout(() => controller.abort(new AgentError('准备超时，已有成果已保留，可以重新运行。')), options.timeoutMs ?? 180000)
    try {
      const wish = owned(row.entry_id, row.user_id)
      const input: AgentInput = { taskId: row.id, wish, profile: parse<Profile>(row.profile),
        reply: row.reply ? parse(row.reply) : null, plan: row.plan ? parse(row.plan) : null,
        sources: parse(row.sources), usage: parse(row.usage) }
      const result = await executor!.run(input, event => update(row.id, signal, event), signal)
      signal.throwIfAborted()
      workTransaction(db, () => {
        if (result.status === 'ready') {
          const current = db.prepare('SELECT plan FROM agent_tasks WHERE id = ?').get(row.id)
          if (current?.plan !== JSON.stringify(result.plan)) appendWorkEvent(db, row.id, 'plan', { plan: result.plan }, now())
        } else appendWorkEvent(db, row.id, 'question', { question: result.question }, now())
        db.prepare(`UPDATE agent_tasks SET status = ?, stage = ?, plan = ?, question = ?, reply = NULL, message = '', updated_at = ?
          WHERE id = ? AND status = 'running'`)
          .run(result.status, result.status === 'ready' ? '准备完成，接下来交给你' : '需要你补充信息',
            result.status === 'ready' ? JSON.stringify(result.plan) : (db.prepare('SELECT plan FROM agent_tasks WHERE id = ?').get(row.id)!.plan as string | null),
            result.status === 'waiting_user' ? JSON.stringify(result.question) : null, now(), row.id)
        appendWorkEvent(db, row.id, 'status', { status: result.status, stage: result.status === 'ready' ? '准备完成，接下来交给你' : '需要你补充信息' }, now())
      })
    } catch (error) {
      const reason = signal.aborted ? signal.reason : error
      const message = reason instanceof AgentError ? reason.message : 'Agent 暂时无法完成准备，请检查模型、搜索服务与工具调用兼容性后重试。'
      workTransaction(db, () => {
        const changed = db.prepare("UPDATE agent_tasks SET status = ?, stage = ?, message = ?, updated_at = ? WHERE id = ? AND status = 'running'")
          .run(stopping ? 'queued' : 'failed', stopping ? '服务停止，稍后继续' : '准备中断', stopping ? '' : message, now(), row.id)
        if (changed.changes) appendWorkEvent(db, row.id, 'status', { status: stopping ? 'queued' : 'failed', stage: stopping ? '服务停止，稍后继续' : '准备中断', message: stopping ? '' : message }, now())
      })
    } finally { clearTimeout(timer); running.delete(row.id); kick() }
  }
  function kick() {
    if (stopping || !executor || scheduled) return
    scheduled = setTimeout(() => {
      scheduled = undefined
      while (!stopping && running.size < (options.concurrency ?? 1)) {
        const row = db.prepare("SELECT * FROM agent_tasks WHERE status = 'queued' ORDER BY created_at, rowid LIMIT 1").get() as TaskRow | undefined
        if (!row) break
        workTransaction(db, () => {
          db.prepare("UPDATE agent_tasks SET status = 'running', stage = '正在理解目标并准备', updated_at = ? WHERE id = ?").run(now(), row.id)
          appendWorkEvent(db, row.id, 'status', { status: 'running', stage: '正在理解目标并准备' }, now())
        })
        const controller = new AbortController()
        // Defer execution until the task is registered, including for synchronous fake executors.
        const promise = Promise.resolve().then(() => execute(row, controller))
        running.set(row.id, { controller, promise })
      }
    }, 0)
  }
  kick()
  return { create, get, run, reply, cancel, kick,
    async close() {
      stopping = true
      if (scheduled) clearTimeout(scheduled)
      for (const task of running.values()) task.controller.abort(new AgentError('服务正在停止。'))
      await Promise.allSettled([...running.values()].map(task => task.promise))
      await executor?.close?.()
    },
  }
}
