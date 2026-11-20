import express, { type ErrorRequestHandler, type RequestHandler, type Request, type Response } from 'express'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes, createHash, scrypt, timingSafeEqual } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { emptyProfile, normalizeProfile, profileKeys, type Profile, type User, type Entry } from '../shared/types.ts'
import type { AgentExecutor } from './agent/contracts.ts'
import { createTaskService, migrateTasks, TaskError } from './agent/tasks.ts'
import { migrateWorkEvents } from './agent/events.ts'
import { createViewService } from './view.ts'
import { createBatchService, migrateBatches, migrateBatchProgress, migrateIdeaMarkers } from './batches.ts'
import type { WishRecognizer } from './agent/recognition.ts'
import { createMemoryService, migrateMemory, MemoryError, type MemoryExtractor } from './agent/memory.ts'
import { migrateUnifiedProfile } from './agent/profile.ts'
import { createIdeaService, migrateIdeas, IdeaError, type IdeaAnalyzer } from './ideas.ts'
import { workTransaction } from './agent/events.ts'
import { savePlanIdeas } from './planIdeas.ts'
import { removeWish, WishError } from './wishes.ts'
import { historicalRecommendations } from './recommendations.ts'

const cookieName = 'wish_session'
const sessionDuration = 7 * 24 * 60 * 60 * 1000
const hashOptions = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }
type UserRow = { id: number; username: string; profile: string; password_hash: string; salt: string }
class HttpError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, '请提交有效的数据。')
  return value as Record<string, unknown>
}
function parseProfile(value: unknown, previous: Profile = emptyProfile()): Profile {
  const input = object(value ?? {})
  const profile = { ...previous }
  for (const key of profileKeys) {
    if (input[key] === undefined) continue
    if (typeof input[key] !== 'string' || input[key].length > Math.max(1000, previous[key].length)) throw new HttpError(400, '画像每项最多 1000 字；已有超长内容可以保留或缩短。')
    profile[key] = input[key].trim()
  }
  return profile
}
function credentials(value: unknown) {
  const input = object(value)
  if (typeof input.username !== 'string' || typeof input.password !== 'string') throw new HttpError(400, '请填写账号和密码。')
  const username = input.username.normalize('NFKC').trim()
  if (username.length < 3 || username.length > 32 || /[\u0000-\u001f\u007f]/u.test(username)) throw new HttpError(400, '账号需为 3–32 位，且不能包含控制字符。')
  if (input.password.length < 8 || input.password.length > 128) throw new HttpError(400, '密码需为 8–128 位。')
  return { username, key: username.toLowerCase(), password: input.password }
}
function passwordHash(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, hashOptions, (error, key) => error ? reject(error) : resolve(key))
  })
}
function digest(token: string) { return createHash('sha256').update(token).digest('hex') }
function publicUser(row: UserRow): User { return { id: row.id, username: row.username, profile: normalizeProfile(JSON.parse(row.profile)) } }
function cookieToken(req: Request) {
  return req.headers.cookie?.split(';').map(item => item.trim()).find(item => item.startsWith(cookieName + '='))?.slice(cookieName.length + 1)
}
function setCookie(res: Response, token: string, maxAge: number, secure: boolean) {
  res.cookie(cookieName, token, { httpOnly: true, sameSite: 'strict', secure, path: '/api', maxAge })
}

export function createApp(options: {
  dbPath: string
  allowedOrigins?: string[]
  secureCookies?: boolean
  trustProxyHops?: number
  now?: () => number
  rateLimitMax?: number
  agent?: AgentExecutor
  memoryExtractor?: MemoryExtractor
  memoryTimeoutMs?: number
  recognizer?: WishRecognizer
  recognitionTimeoutMs?: number
  ideaAnalyzer?: IdeaAnalyzer
  ideaTimeoutMs?: number
  agentLimits?: { timeoutMs?: number; concurrency?: number; maxModelCalls?: number; maxWebCalls?: number }
}) {
  if (options.dbPath !== ':memory:') mkdirSync(dirname(options.dbPath), { recursive: true })
  const db = new DatabaseSync(options.dbPath)
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;')
  const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
  if (version > 13) { db.close(); throw new Error('数据库版本高于当前程序支持的版本。') }
  if (version === 0) db.exec(`
    BEGIN;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL, username_key TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL, salt TEXT NOT NULL, profile TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
    CREATE TABLE IF NOT EXISTS entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      mode TEXT NOT NULL CHECK(mode IN ('input', 'output')),
      text TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS entries_owner_time ON entries(user_id, created_at DESC, id DESC);
    PRAGMA user_version = 1;
    COMMIT;
  `)
  if (version < 2) migrateTasks(db)
  if (version < 4) migrateWorkEvents(db)
  if (version < 5) migrateBatches(db)
  migrateMemory(db)
  migrateBatchProgress(db)
  migrateUnifiedProfile(db)
  migrateIdeas(db)
  migrateIdeaMarkers(db)
  const ideas = createIdeaService(db, { analyzer: options.ideaAnalyzer, timeoutMs: options.ideaTimeoutMs, now: options.now })
  const memory = createMemoryService(db, { extractor: options.memoryExtractor, timeoutMs: options.memoryTimeoutMs, now: options.now })
  const tasks = createTaskService(db, { executor: options.agent, memory, ...options.agentLimits, now: options.now })
  const batches = createBatchService(db, { tasks, memory, ideas, recognizer: options.recognizer, now: options.now, timeoutMs: options.recognitionTimeoutMs })
  const view = createViewService(db, memory, batches)
  const app = express()
  const now = options.now ?? Date.now
  const origins = new Set(options.allowedOrigins ?? [
    'http://127.0.0.1:5173', 'http://localhost:5173',
    'http://127.0.0.1:3001', 'http://localhost:3001',
  ])
  const attempts = new Map<string, { count: number; expires: number }>()
  app.disable('x-powered-by')
  if (options.trustProxyHops) app.set('trust proxy', options.trustProxyHops)
  app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next() })
  app.get('/api/health', (_req, res) => { res.json({ status: 'ok' }) })
  app.use('/api', (req, _res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      if (req.headers.origin && !origins.has(req.headers.origin)) throw new HttpError(403, '不允许的请求来源。')
      if (!req.is('application/json')) throw new HttpError(415, '请使用 JSON 格式提交数据。')
    }
    next()
  })
  // A migrated field may exceed the ordinary request limit. Bound profile edits
  // by this account's stored size so existing text can be retained or shortened.
  const parseProfileEdit: RequestHandler = (req, res, next) => {
    const user = currentUser(req)
    express.json({ limit: Math.max(64 * 1024, user.profile.length * 6 + 32768) })(req, res, next)
  }
  app.patch(['/api/me/profile', '/api/profile'], parseProfileEdit)
  app.post('/api/me/profile/update', parseProfileEdit)
  app.use(express.json({ limit: '64kb' }))
  app.use(['/api/auth/register', '/api/auth/login'], (req, _res, next) => {
    if (req.method !== 'POST') return next()
    for (const [key, value] of attempts) if (value.expires <= now()) attempts.delete(key)
    const key = req.ip ?? 'local'
    const attempt = attempts.get(key) ?? { count: 0, expires: now() + 15 * 60 * 1000 }
    attempt.count++
    attempts.set(key, attempt)
    if (attempt.count > (options.rateLimitMax ?? 10)) throw new HttpError(429, '尝试次数过多，请在 15 分钟后重试。')
    next()
  })
  const findUser = (key: string) => db.prepare('SELECT * FROM users WHERE username_key = ?').get(key) as UserRow | undefined
  function issueSession(req: Request, userId: number) {
    const previous = cookieToken(req)
    if (previous) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(digest(previous))
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now())
    const token = randomBytes(32).toString('base64url')
    db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(digest(token), userId, now() + sessionDuration)
    return token
  }
  function currentUser(req: Request): UserRow {
    const token = cookieToken(req)
    if (!token) throw new HttpError(401, '请先登录。')
    const row = db.prepare(`
      SELECT users.* FROM sessions JOIN users ON users.id = sessions.user_id
      WHERE sessions.token_hash = ? AND sessions.expires_at > ?
    `).get(digest(token), now()) as UserRow | undefined
    if (!row) throw new HttpError(401, '登录已过期，请重新登录。')
    return row
  }
  app.post('/api/auth/register', async (req, res) => {
    const input = object(req.body)
    const { username, key, password } = credentials(input)
    const profile = parseProfile(input.profile)
    if (findUser(key)) throw new HttpError(409, '这个账号已被注册。')
    const salt = randomBytes(16).toString('hex')
    const hash = await passwordHash(password, salt)
    // Hashing is asynchronous; check again before the synchronous transaction.
    if (findUser(key)) throw new HttpError(409, '这个账号已被注册。')
    db.exec('BEGIN')
    let token: string
    let row: UserRow
    try {
      const result = db.prepare('INSERT INTO users (username, username_key, password_hash, salt, profile) VALUES (?, ?, ?, ?, ?)').run(username, key, hash.toString('hex'), salt, JSON.stringify(profile))
      memory.initialize(Number(result.lastInsertRowid))
      row = db.prepare('SELECT * FROM users WHERE id = ?').get(result.lastInsertRowid) as UserRow
      token = issueSession(req, row.id)
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }
    setCookie(res, token, sessionDuration, options.secureCookies ?? false)
    res.status(201).json({ user: publicUser(row) })
  })
  app.post('/api/auth/login', async (req, res) => {
    const { key, password } = credentials(req.body)
    const row = findUser(key)
    const candidate = await passwordHash(password, row?.salt ?? 'missing-user-dummy-salt')
    if (!row || !timingSafeEqual(candidate, Buffer.from(row.password_hash, 'hex'))) throw new HttpError(401, '账号或密码不正确。')
    const token = issueSession(req, row.id)
    setCookie(res, token, sessionDuration, options.secureCookies ?? false)
    res.json({ user: publicUser(row) })
  })
  app.post('/api/auth/logout', (req, res) => {
    const token = cookieToken(req)
    if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(digest(token))
    setCookie(res, '', 0, options.secureCookies ?? false)
    res.status(204).end()
  })
  app.get('/api/auth/me', (req, res) => { res.json({ user: publicUser(currentUser(req)) }) })
  app.patch('/api/profile', (req, res) => {
    const user = currentUser(req)
    const snapshot = memory.updateProfile(user.id, req.body)
    res.json({ user: { ...publicUser(user), profile: snapshot.profile } })
  })
  app.get('/api/me/profile', (req, res) => {
    res.json(memory.read(currentUser(req).id))
  })
  function updateProfile(req: Request, res: Response) {
    const user = currentUser(req)
    const body = object(req.body)
    if (!Number.isSafeInteger(body.revision) || Number(body.revision) < 0) throw new HttpError(400, '请提供当前画像版本。')
    const snapshot = memory.updateProfile(user.id, body.profile, body.revision)
    res.json({ ...snapshot, user: { ...publicUser(user), profile: snapshot.profile } })
  }
  app.patch('/api/me/profile', updateProfile)
  app.post('/api/me/profile/update', updateProfile)
  app.patch('/api/me/profile/facts/:id', (req, res) => {
    currentUser(req)
    res.status(410).json({ error: '个人记忆已整合到个人画像，请刷新页面后编辑画像。' })
  })
  app.delete('/api/me/profile/facts/:id', (req, res) => {
    currentUser(req)
    res.status(410).json({ error: '个人记忆已整合到个人画像，请刷新页面后编辑画像。' })
  })
  function deleteProfile(req: Request, res: Response) {
    memory.remove(currentUser(req).id)
    res.status(204).end()
  }
  app.delete('/api/me/profile', deleteProfile)
  app.post('/api/me/profile/delete', deleteProfile)
  function entryResult(row: { id: number; mode: Entry['mode']; text: string; created_at: number }): Entry {
    return { id: row.id, mode: row.mode, text: row.text, createdAt: new Date(row.created_at).toISOString() }
  }
  function planEntryId(req: Request) {
    const entryId = Number(req.params.entryId)
    if (!Number.isSafeInteger(entryId) || entryId < 1) throw new HttpError(400, '愿望编号不正确。')
    return entryId
  }
  app.get('/api/entries/:entryId/plan', (req, res) => {
    const user = currentUser(req)
    res.json(tasks.get(planEntryId(req), user.id))
  })
  app.post('/api/entries/:entryId/plan/run', (req, res) => {
    const user = currentUser(req)
    const body = object(req.body)
    res.status(202).json(tasks.run(planEntryId(req), user.id, publicUser(user).profile, body.taskId))
  })
  app.post('/api/entries/:entryId/plan/reply', (req, res) => {
    const user = currentUser(req)
    const body = object(req.body)
    res.status(202).json(tasks.reply(planEntryId(req), user.id, body.taskId, body.questionId, body.text))
  })
  app.post('/api/entries/:entryId/plan/cancel', (req, res) => {
    const user = currentUser(req)
    res.json(tasks.cancel(planEntryId(req), user.id, object(req.body).taskId))
  })
  app.get('/api/view/user-records', (req, res) => {
    res.json(view.users(currentUser(req).id, req.query.cursor))
  })
  app.get('/api/view/agent-runs', (req, res) => {
    res.json(view.runs(currentUser(req).id, req.query.cursor))
  })
  app.get('/api/view/agent-runs/:taskId', (req, res) => {
    res.json(view.detail(currentUser(req).id, String(req.params.taskId)))
  })
  app.get('/api/entries', (req, res) => {
    const user = currentUser(req)
    const rows = db.prepare(`SELECT id, mode, text, created_at FROM entries e WHERE user_id = ?
      AND NOT EXISTS (SELECT 1 FROM wish_deletions d WHERE d.entry_id=e.id AND d.user_id=e.user_id)
      ORDER BY created_at DESC, id DESC`).all(user.id)
    res.json({ entries: rows.map(row => entryResult(row as Parameters<typeof entryResult>[0])) })
  })
  function deleteEntry(req: Request, res: Response) {
    res.json(removeWish(db, currentUser(req).id, planEntryId(req)))
  }
  app.delete('/api/entries/:entryId', deleteEntry)
  app.post('/api/entries/:entryId/delete', deleteEntry)
  app.post('/api/wish-batches', (req, res) => {
    const user = currentUser(req)
    const body = object(req.body)
    res.status(202).json({ batch: batches.create(user.id, body.text, body.requestId, publicUser(user).profile) })
  })
  app.get('/api/wish-batches', (req, res) => {
    res.json(batches.list(currentUser(req).id, req.query.cursor))
  })
  app.get('/api/wish-batches/:batchId', (req, res) => {
    res.json({ batch: batches.get(String(req.params.batchId), currentUser(req).id) })
  })
  app.post('/api/wish-batches/:batchId/retry', (req, res) => {
    res.status(202).json({ batch: batches.retry(String(req.params.batchId), currentUser(req).id) })
  })
  app.post('/api/entries', (req, res) => {
    const user = currentUser(req)
    const input = object(req.body)
    if (input.mode !== 'input' && input.mode !== 'output') throw new HttpError(400, '请选择输入或输出模式。')
    if (typeof input.text !== 'string' || !input.text.trim() || input.text.length > 2000) throw new HttpError(400, '记录需为 1–2000 字。')
    const text = input.text.trim()
    const time = now()
    db.exec('BEGIN')
    let entryId: number
    try {
      const result = db.prepare('INSERT INTO entries (user_id, mode, text, created_at) VALUES (?, ?, ?, ?)').run(user.id, input.mode, text, time)
      entryId = Number(result.lastInsertRowid)
      tasks.create(entryId, user.id, publicUser(user).profile)
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }
    tasks.kick()
    res.status(201).json({ entry: entryResult({ id: entryId, mode: input.mode, text, created_at: time }) })
  })
  app.get('/api/recommendations', (req, res) => {
    res.json({ recommendations: historicalRecommendations(db, currentUser(req).id, now()) })
  })
  app.get('/api/ideas', (req, res) => {
    const collectionId = req.query.collectionId === 'all' ? null : (req.query.collectionId ? String(req.query.collectionId) : undefined)
    res.json(ideas.graph(currentUser(req).id, collectionId))
  })
  app.post('/api/ideas', (req, res) => {
    const body = object(req.body)
    const collectionId = body.collectionId === null || body.collectionId === undefined ? null : String(body.collectionId)
    res.status(201).json({ idea: ideas.create(currentUser(req).id, req.body, null, collectionId) })
  })
  app.post('/api/ideas/import', (req, res) => {
    res.status(201).json({ idea: ideas.importEntry(currentUser(req).id, req.body) })
  })
  app.get('/api/idea-collections', (req, res) => {
    res.json({ collections: ideas.graph(currentUser(req).id).collections })
  })
  app.post('/api/idea-collections', (req, res) => {
    res.status(201).json({ collection: ideas.createCollection(currentUser(req).id, req.body) })
  })
  function updateIdeaCollection(req: Request, res: Response) {
    res.json({ collection: ideas.updateCollection(currentUser(req).id, String(req.params.id), req.body) })
  }
  app.patch('/api/idea-collections/:id', updateIdeaCollection)
  app.post('/api/idea-collections/:id/update', updateIdeaCollection)
  function deleteIdeaCollection(req: Request, res: Response) {
    ideas.removeCollection(currentUser(req).id, String(req.params.id))
    res.status(204).end()
  }
  app.delete('/api/idea-collections/:id', deleteIdeaCollection)
  app.post('/api/idea-collections/:id/delete', deleteIdeaCollection)
  app.post('/api/ideas/:id/move', (req, res) => {
    const body = object(req.body)
    const collectionId = body.collectionId === null ? null : String(body.collectionId)
    ideas.moveIdea(currentUser(req).id, String(req.params.id), collectionId)
    res.status(204).end()
  })
  app.post('/api/ideas/plan', (req, res) => {
    const user = currentUser(req)
    const input = ideas.planInput(user.id, req.body)
    const entryId = input.previousEntryId ?? workTransaction(db, () => {
      const result = db.prepare("INSERT INTO entries(user_id,mode,text,created_at) VALUES(?,'input',?,?)").run(user.id, input.prompt, now())
      const id = Number(result.lastInsertRowid)
      tasks.create(id, user.id, publicUser(user).profile)
      // Quoted inspiration is source material, never a new autobiographical statement.
      db.prepare('UPDATE agent_tasks SET memory_eligible=0 WHERE entry_id=? AND user_id=?').run(id, user.id)
      db.prepare('INSERT INTO idea_plan_requests VALUES(?,?,?,?)').run(user.id, input.requestId, id, input.payload)
      savePlanIdeas(db, user.id, id, input.ideas)
      return id
    })
    tasks.kick()
    res.status(202).json({ entryId })
  })
  app.post('/api/ideas/:id/analyze', (req, res) => {
    ideas.retry(currentUser(req).id, String(req.params.id))
    res.status(202).json({ status: 'queued' })
  })
  function updateIdeaEdge(req: Request, res: Response) {
    ideas.edge(currentUser(req).id, String(req.params.id), object(req.body).status)
    res.status(204).end()
  }
  app.patch('/api/idea-edges/:id', updateIdeaEdge)
  app.post('/api/idea-edges/:id/update', updateIdeaEdge)
  function deleteIdea(req: Request, res: Response) {
    ideas.remove(currentUser(req).id, String(req.params.id))
    res.status(204).end()
  }
  app.delete('/api/ideas/:id', deleteIdea)
  app.post('/api/ideas/:id/delete', deleteIdea)
  app.use('/api', (_req, res) => { res.status(404).json({ error: '接口不存在。' }) })
  const errors: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
    if (error instanceof HttpError || error instanceof TaskError || error instanceof MemoryError || error instanceof IdeaError || error instanceof WishError) { res.status(error.status).json({ error: error.message }); return }
    if (error && typeof error === 'object' && 'status' in error && (error.status === 400 || error.status === 413)) {
      res.status(error.status).json({ error: error.status === 413 ? '提交的数据过大。' : 'JSON 数据格式不正确。' })
      return
    }
    // Never log request bodies, passwords, or session tokens.
    console.error('账号服务发生内部错误。')
    res.status(500).json({ error: '暂时无法完成操作，请稍后重试。' })
  }
  app.use(errors)
  return { app, close: async () => { await ideas.close(); await batches.close(); await tasks.close(); db.close() } }
}
