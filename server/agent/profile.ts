import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { emptyProfile, normalizeProfile, profileKeys, type AgentPlan, type MemoryFact, type MemoryStatus,
  type Profile, type ProfileSnapshot, type ProfileFieldMeta, type MemoryFailureCode } from '../../shared/types.ts'
import { workTransaction } from './events.ts'
import { defaultTimeouts } from '../../shared/timeouts.ts'

type Field = typeof profileKeys[number]
export const profileUpdateSchema = z.object({
  updates: z.array(z.object({ field: z.enum(profileKeys), value: z.string().trim().min(1),
    sourceQuotes: z.array(z.string().trim().min(2).max(2000)).min(1).max(12),
  }).strict()).max(5),
}).strict()
export type ProfileUpdate = z.infer<typeof profileUpdateSchema>['updates'][number]
export type ProfileExtractor = (input: { text: string; profile: Profile; feedback?: string }, signal: AbortSignal) => Promise<unknown>
export const defaultProfileTimeoutMs = defaultTimeouts.profile
export class ProfileProcessingError extends Error {
  code: MemoryFailureCode
  retryable: boolean
  constructor(code: MemoryFailureCode, message: string, retryable = false) {
    super(message); this.code = code; this.retryable = retryable
  }
}
export class ProfileError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}
type StateRow = { id: string; field: Field; version: number; source: ProfileFieldMeta['source'];
  source_quote: string; source_id: string; updated_at: number }
const categoryField = { skill: 'skills', background: 'occupation', expression: 'preferences', planning: 'preferences' } as const
const fieldCategory = { occupation: 'background', skills: 'skill', interests: 'background', goals: 'planning', preferences: 'expression' } as const
const hash = (source: string) => createHash('sha256').update(source).digest('hex')

function insertStates(db: DatabaseSync, userId: number, profile: Profile, source: ProfileFieldMeta['source'], time: number) {
  for (const field of profileKeys) {
    const value = profile[field]
    const id = randomUUID()
    const inserted = db.prepare(`INSERT OR IGNORE INTO profile_field_state
      (id,user_id,field,version,source,source_quote,source_id,updated_at) VALUES(?,?,?,?,?,?,?,?)`)
      .run(id, userId, field, value ? 1 : 0, value ? source : 'empty', '', source, value ? time : 0)
    if (inserted.changes && value) db.prepare('INSERT INTO profile_field_changes VALUES(?,?,?,?,?,?,?)')
      .run(id, 1, value, source, '', source, time)
  }
}

export function migrateUnifiedProfile(db: DatabaseSync) {
  workTransaction(db, () => {
    const columns = db.prepare('PRAGMA table_info(users)').all().map(row => row.name)
    const first = !columns.includes('profile_revision')
    if (first) db.exec('ALTER TABLE users ADD COLUMN profile_revision INTEGER NOT NULL DEFAULT 0')
    db.exec(`
      CREATE TABLE IF NOT EXISTS profile_field_state (
        id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        field TEXT NOT NULL CHECK(field IN ('occupation','skills','interests','goals','preferences')),
        version INTEGER NOT NULL, source TEXT NOT NULL, source_quote TEXT NOT NULL,
        source_id TEXT NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(user_id,field)
      );
      CREATE TABLE IF NOT EXISTS profile_field_changes (
        field_id TEXT NOT NULL REFERENCES profile_field_state(id) ON DELETE CASCADE,
        version INTEGER NOT NULL, content TEXT NOT NULL, source TEXT NOT NULL,
        source_quote TEXT NOT NULL, source_id TEXT NOT NULL, updated_at INTEGER NOT NULL,
        PRIMARY KEY(field_id,version)
      );
    `)
    if (first) for (const row of db.prepare('SELECT id,profile FROM users').all()) {
      const userId = Number(row.id)
      const profile = normalizeProfile(JSON.parse(String(row.profile)))
      const seen = new Map(profileKeys.map(field => [field, new Set([profile[field], ...profile[field].split('\n')])]))
      const facts = db.prepare('SELECT category,content FROM profile_facts WHERE user_id=? ORDER BY updated_at,id').all(userId)
      for (const fact of facts) {
        const field = categoryField[fact.category as keyof typeof categoryField]
        const value = String(fact.content)
        if (!seen.get(field)!.has(value)) {
          profile[field] = profile[field] ? profile[field] + '\n' + value : value
          seen.get(field)!.add(value)
        }
      }
      db.prepare('UPDATE users SET profile=? WHERE id=?').run(JSON.stringify(profile), userId)
      insertStates(db, userId, profile, 'migration', Date.now())
    }
    db.exec('PRAGMA user_version = 8')
  })
}

function explicitQuote(text: string, quote: string) {
  const plain = text.replace(/```[\s\S]*?(?:```|$)/g, '').replace(/`[^`]*`/g, '')
    .replace(/“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|"[^"\n]*"|(?<!\w)'[^'\n]*'(?!\w)/g, '').replace(/^\s*>.*$/gm, '')
  if (!plain.includes(quote) || !/(我|本人|\bI\b|\bmy\b)/i.test(quote)) return false
  const context = /(这次|本次|今天|明天|本周|下周|本项目|这个项目|截止|交付|如果|假如|可能|也许|同学|朋友|他说|她说|文章|引用|转述|例如|比如|举例|this time|this project|perhaps|maybe|for example|said|says)/i
  return !context.test(quote) && plain.split(/[。！？!?\n；;]/).some(part => part.includes(quote) && !context.test(part))
}

export function createProfileService(db: DatabaseSync, options: { extractor?: ProfileExtractor; timeoutMs?: number; now?: () => number } = {}) {
  const now = options.now ?? Date.now
  function initialize(userId: number) {
    const row = db.prepare('SELECT profile FROM users WHERE id=?').get(userId)
    if (!row) throw new ProfileError(404, '未找到账号。')
    insertStates(db, userId, normalizeProfile(JSON.parse(String(row.profile))), 'manual', now())
  }
  function read(userId: number): ProfileSnapshot {
    const row = db.prepare('SELECT profile,profile_revision FROM users WHERE id=?').get(userId)
    if (!row) throw new ProfileError(404, '未找到账号。')
    const fields = {} as ProfileSnapshot['fields']
    const states = db.prepare('SELECT * FROM profile_field_state WHERE user_id=?').all(userId) as StateRow[]
    if (states.length !== profileKeys.length) throw new Error('Incomplete profile field state')
    for (const state of states) fields[state.field] = { id: state.id, version: state.version,
      source: state.source, updatedAt: state.updated_at ? new Date(state.updated_at).toISOString() : null }
    return { profile: normalizeProfile(JSON.parse(String(row.profile))), revision: Number(row.profile_revision), fields }
  }
  function list(userId: number): MemoryFact[] {
    const snapshot = read(userId)
    return profileKeys.filter(key => snapshot.profile[key]).map(key => ({ id: snapshot.fields[key].id,
      key, category: fieldCategory[key], content: snapshot.profile[key], sourceQuote: '', sourceId: 'profile:' + key,
      version: snapshot.fields[key].version, updatedAt: snapshot.fields[key].updatedAt! }))
  }
  function epoch(userId: number) {
    return Number(db.prepare('SELECT epoch FROM memory_state WHERE user_id=?').get(userId)?.epoch ?? 0)
  }
  function bump(userId: number) {
    db.prepare('INSERT INTO memory_state VALUES(?,1) ON CONFLICT(user_id) DO UPDATE SET epoch=epoch+1').run(userId)
  }
  function forgetSources(userId: number) {
    for (const row of db.prepare('SELECT id FROM entries WHERE user_id=?').all(userId)) db.prepare('INSERT OR IGNORE INTO memory_receipts VALUES(?,?)').run(userId, hash('entry:' + row.id))
    for (const row of db.prepare('SELECT id FROM wish_batches WHERE user_id=?').all(userId)) db.prepare('INSERT OR IGNORE INTO memory_receipts VALUES(?,?)').run(userId, hash('batch:' + row.id))
    for (const row of db.prepare('SELECT a.task_id,a.question_id FROM agent_answers a JOIN agent_tasks t ON t.id=a.task_id WHERE t.user_id=?').all(userId)) {
      db.prepare('INSERT OR IGNORE INTO memory_receipts VALUES(?,?)').run(userId, hash('answer:' + row.task_id + ':' + row.question_id))
    }
  }
  function clearHistory(userId: number, field: Field, id: string) {
    db.prepare('DELETE FROM profile_field_changes WHERE field_id=?').run(id)
    for (const category of Object.keys(categoryField) as (keyof typeof categoryField)[]) {
      if (categoryField[category] === field) db.prepare('DELETE FROM profile_facts WHERE user_id=? AND category=?').run(userId, category)
    }
  }
  function change(userId: number, field: Field, value: string, source: 'manual' | 'automatic', quote: string, sourceId: string, current: ProfileSnapshot) {
    const state = current.fields[field]
    const version = state.version + 1
    const time = now()
    if (!value) clearHistory(userId, field, state.id)
    db.prepare('UPDATE profile_field_state SET version=?,source=?,source_quote=?,source_id=?,updated_at=? WHERE id=? AND user_id=?')
      .run(version, source, quote, sourceId, time, state.id, userId)
    if (value) db.prepare('INSERT INTO profile_field_changes VALUES(?,?,?,?,?,?,?)').run(state.id, version, value, source, quote, sourceId, time)
  }
  function updateProfile(userId: number, input: unknown, revision?: unknown): ProfileSnapshot {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ProfileError(400, '请提交有效的画像。')
    return workTransaction(db, () => {
      const current = read(userId)
      if (revision !== undefined && (!Number.isSafeInteger(revision) || revision !== current.revision)) throw new ProfileError(409, '画像已更新，你的编辑尚未保存。请刷新画像后再修改。')
      const values = input as Record<string, unknown>
      const next = { ...current.profile }
      for (const field of profileKeys) {
        if (values[field] === undefined) continue
        if (typeof values[field] !== 'string' || values[field].length > Math.max(1000, current.profile[field].length)) throw new ProfileError(400, '画像每项最多 1000 字；已有超长内容可以保留或缩短。')
        next[field] = values[field].trim()
      }
      let changed = false
      let cleared = false
      for (const field of profileKeys) if (next[field] !== current.profile[field]) {
        change(userId, field, next[field], 'manual', '', 'manual', current)
        changed = true; cleared ||= !next[field]
      }
      if (changed) {
        db.prepare('UPDATE users SET profile=?,profile_revision=profile_revision+1 WHERE id=?').run(JSON.stringify(next), userId)
        if (cleared) forgetSources(userId)
        if (cleared) bump(userId)
      }
      return read(userId)
    })
  }
  function remove(userId: number) {
    return workTransaction(db, () => {
      const current = read(userId)
      for (const field of profileKeys) change(userId, field, '', 'manual', '', 'manual', current)
      db.prepare('DELETE FROM profile_facts WHERE user_id=?').run(userId)
      db.prepare('UPDATE users SET profile=?,profile_revision=profile_revision+1 WHERE id=?').run(JSON.stringify(emptyProfile()), userId)
      forgetSources(userId); bump(userId)
    })
  }
  async function prepareOnce(userId: number, sourceId: string, text: string, eligible: boolean, signal: AbortSignal) {
    let snapshot: ProfileSnapshot
    let generation: number
    const status: MemoryStatus = { load: 'loaded', save: 'unchanged' }
    const loaded = () => ({ profile: read(userId).profile, facts: list(userId), status })
    const fail = (code: MemoryFailureCode, message: string) => {
      status.save = 'failed'; status.error = { code, message }
    }
    const unavailable = () => ({ profile: emptyProfile(), facts: [], status: { load: 'failed', save: 'failed',
      error: { code: 'storage', message: '个人画像读取失败，请稍后重试。' } } as MemoryStatus })
    try { snapshot = read(userId); generation = epoch(userId) } catch { return unavailable() }
    try {
      if (!eligible || db.prepare('SELECT 1 FROM memory_receipts WHERE user_id=? AND source_hash=?').get(userId, hash(sourceId))) return loaded()
    } catch { return unavailable() }
    if (!options.extractor) {
      fail('not_configured', '画像模型尚未配置，请检查后端模型配置。')
      return loaded()
    }
    const controller = new AbortController()
    const combined = AbortSignal.any([signal, controller.signal])
    const timeoutMs = options.timeoutMs ?? defaultProfileTimeoutMs
    const timer = setTimeout(() => controller.abort(new ProfileProcessingError('timeout', '画像处理超过 ' + timeoutMs / 1000 + ' 秒，请重试。')), timeoutMs)
    let abort: (() => void) | undefined
    try {
      const aborted = new Promise<never>((_resolve, reject) => {
        abort = () => reject(combined.reason)
        combined.addEventListener('abort', abort, { once: true })
        if (combined.aborted) abort()
      })
      let updates: ProfileUpdate[] = []
      let feedback: string | undefined
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const extraction = options.extractor({ text, profile: snapshot.profile, ...(feedback ? { feedback } : {}) }, combined)
            .catch(error => {
              if (error instanceof ProfileProcessingError) throw error
              throw new ProfileProcessingError('model_request', '画像模型请求失败，请检查接口、密钥或服务状态后重试。')
            })
          const raw = await Promise.race([extraction, aborted])
          combined.throwIfAborted()
          const parsed = profileUpdateSchema.safeParse(raw)
          if (!parsed.success) throw new ProfileProcessingError('invalid_output',
            '画像返回格式不正确（' + parsed.error.issues.slice(0, 5).map(issue => issue.path.join('.') || 'updates').join('、') + '）。请按 updates/field/value/sourceQuotes 格式返回。', true)
          updates = parsed.data.updates
          if (new Set(updates.map(update => update.field)).size !== updates.length) {
            throw new ProfileProcessingError('invalid_update', '画像返回了重复字段，每个字段只能更新一次。', true)
          }
          if (updates.some(update => update.value.length > Math.max(1000, snapshot.profile[update.field].length))) {
            throw new ProfileProcessingError('invalid_update', '画像更新超过字段长度限制，请缩短到 1000 字内；已有超长内容只能保持或缩短。', true)
          }
          if (updates.some(update => update.sourceQuotes.some(quote => !explicitQuote(text, quote)))) {
            throw new ProfileProcessingError('invalid_update', '画像来源校验未通过。sourceQuotes 必须逐字引用本次原文中的本人长期自述，排除临时、引用、他人和不确定信息；无合格变化返回空 updates。', true)
          }
          break
        } catch (error) {
          combined.throwIfAborted()
          if (attempt === 0 && error instanceof ProfileProcessingError && error.retryable) { feedback = error.message; continue }
          throw error
        }
      }
      workTransaction(db, () => {
        const receipt = db.prepare('INSERT OR IGNORE INTO memory_receipts VALUES(?,?)').run(userId, hash(sourceId))
        if (!receipt.changes) return
        if (generation !== epoch(userId)) { fail('conflict', '画像已被清空或修改，已丢弃迟到结果，保留你的最新修改。'); return }
        const current = read(userId)
        const next = { ...current.profile }
        let changed = false
        for (const update of updates) {
          if (current.fields[update.field].version !== snapshot.fields[update.field].version) { fail('conflict', '画像字段已被修改，冲突字段未覆盖，请检查当前画像。'); continue }
          if (update.value === current.profile[update.field]) continue
          writeAutomatic(userId, update, sourceId, current)
          next[update.field] = update.value; changed = true
          if (status.save !== 'failed') status.save = 'saved'
        }
        if (changed) db.prepare('UPDATE users SET profile=?,profile_revision=profile_revision+1 WHERE id=?').run(JSON.stringify(next), userId)
      })
    } catch (error) {
      signal.throwIfAborted()
      const reason = controller.signal.aborted ? controller.signal.reason : error
      if (reason instanceof ProfileProcessingError) fail(reason.code, reason.message)
      else fail('storage', '画像保存失败，已有画像保留，请稍后重试。')
    }
    finally { clearTimeout(timer); if (abort) combined.removeEventListener('abort', abort) }
    try { return loaded() } catch { return unavailable() }
  }
  function writeAutomatic(userId: number, update: ProfileUpdate, sourceId: string, current: ProfileSnapshot) {
    const id = current.fields[update.field].id
    const version = current.fields[update.field].version + 1
    const quote = update.sourceQuotes.join('\n')
    db.prepare(`UPDATE profile_field_state SET version=?,source='automatic',source_quote=?,source_id=?,updated_at=? WHERE id=? AND user_id=?`)
      .run(version, quote, sourceId, now(), id, userId)
    db.prepare('INSERT INTO profile_field_changes VALUES(?,?,?,?,?,?,?)').run(id, version, update.value, 'automatic', quote, sourceId, now())
  }
  const pending = new Map<string, ReturnType<typeof prepareOnce>>()
  async function prepare(userId: number, sourceId: string, text: string, eligible: boolean, signal: AbortSignal) {
    signal.throwIfAborted()
    if (!eligible) return prepareOnce(userId, sourceId, text, false, signal)
    const key = userId + ':' + sourceId
    const previous = pending.get(key)
    if (previous) {
      let abort: (() => void) | undefined
      try { return await Promise.race([previous, new Promise<never>((_resolve, reject) => {
        abort = () => reject(signal.reason); signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort()
      })]) } finally { if (abort) signal.removeEventListener('abort', abort) }
    }
    const operation = prepareOnce(userId, sourceId, text, true, signal)
    pending.set(key, operation)
    try { return await operation } finally { pending.delete(key) }
  }
  function references(userId: number, plan: AgentPlan | null): AgentPlan | null {
    if (!plan?.memoryReferences) return plan
    try { return { ...plan, memoryReferences: plan.memoryReferences.flatMap(ref => {
      const row = db.prepare(`SELECT h.content,f.field FROM profile_field_changes h JOIN profile_field_state f ON f.id=h.field_id
        WHERE f.user_id=? AND f.id=? AND h.version=?`).get(userId, ref.id, ref.version)
        ?? db.prepare(`SELECT h.content FROM profile_fact_changes h JOIN profile_facts f ON f.id=h.fact_id
          WHERE f.user_id=? AND f.id=? AND h.version=?`).get(userId, ref.id, ref.version)
      return row ? [{ id: ref.id, version: ref.version, ...(row.field ? { field: row.field as Field } : {}), content: String(row.content) }] : []
    }) } } catch { return { ...plan, memoryReferences: [] } }
  }
  return { initialize, read, list, updateProfile, remove, prepare, references }
}
