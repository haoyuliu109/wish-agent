import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { createApp } from '../app.ts'
import { migrateTasks } from './tasks.ts'
import { migrateWorkEvents } from './events.ts'
import { migrateBatches } from '../batches.ts'
import { createMemoryService, createMemoryExtractor, migrateMemory, type MemoryExtractor } from './memory.ts'
import { migrateUnifiedProfile } from './profile.ts'
import { emptyProfile, type ProfileKey, type ProfileSnapshot, type AgentPlan, type AgentPlanResponse } from '../../shared/types.ts'
import type { AgentExecutor, AgentInput } from './contracts.ts'
import type { WishRecognizer } from './recognition.ts'
import { createDeepExecutor } from './runtime.ts'

const signal = () => new AbortController().signal
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const update = (field: ProfileKey = 'skills', value = '熟悉 Python', quote = '我熟悉 Python') =>
  ({ field, value, sourceQuotes: [quote] })
function fixture(extractor?: MemoryExtractor, timeoutMs = 10000, seed?: (db: DatabaseSync) => void) {
  const db = new DatabaseSync(':memory:')
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE users(id INTEGER PRIMARY KEY, profile TEXT NOT NULL);
    CREATE TABLE entries(id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id), mode TEXT, text TEXT, created_at INTEGER);`)
  db.prepare('INSERT INTO users VALUES(?,?)').run(1, JSON.stringify(emptyProfile()))
  db.prepare('INSERT INTO users VALUES(?,?)').run(2, JSON.stringify(emptyProfile()))
  migrateTasks(db); migrateWorkEvents(db); migrateBatches(db); migrateMemory(db)
  seed?.(db); migrateUnifiedProfile(db)
  return { db, memory: createMemoryService(db, { extractor, timeoutMs }) }
}
function legacy(db: DatabaseSync, id: string, category: string, content: string) {
  db.prepare('INSERT INTO profile_facts VALUES(?,1,?,?,?,?,?,1,1)').run(id, category, id, content, '来源原话', 'entry:old')
  db.prepare('INSERT INTO profile_fact_changes VALUES(?,1,?,?,?,1)').run(id, content, '来源原话', 'entry:old')
}

test('v8 迁移完整保留旧手填与自动资料、仅去重完全相同文本，重复迁移不追加', () => {
  const long = '长'.repeat(1200)
  const f = fixture(undefined, 10000, db => {
    db.prepare('UPDATE users SET profile=? WHERE id=1').run(JSON.stringify({ occupation: '学生', interests: '编程', goals: '做工具', preferences: '简明' }))
    legacy(db, 'bg', 'background', '学生'); legacy(db, 'bg2', 'background', '开发者')
    legacy(db, 'skill', 'skill', long); legacy(db, 'skill2', 'skill', long)
    legacy(db, 'p1', 'expression', '喜欢示例'); legacy(db, 'p2', 'planning', '小步骤')
  })
  try {
    const a = f.memory.read(1)
    assert.deepEqual(a.profile, { occupation: '学生\n开发者', skills: long, interests: '编程', goals: '做工具', preferences: '简明\n喜欢示例\n小步骤' })
    assert.equal(f.memory.list(1).length, 5)
    migrateUnifiedProfile(f.db)
    assert.deepEqual(f.memory.read(1), a)
    assert.equal(f.db.prepare('PRAGMA user_version').get()!.user_version, 8)
    assert.equal(f.memory.references(1, { ...plan, memoryReferences: [{ id: 'skill', version: 1 }] })!.memoryReferences![0].content, long)
    assert.equal(f.memory.references(2, { ...plan, memoryReferences: [{ id: 'skill', version: 1 }] })!.memoryReferences!.length, 0)
    assert.throws(() => f.memory.updateProfile(1, { skills: long + '多' }, a.revision), /1000/)
    f.memory.updateProfile(1, { skills: long.slice(0, -1) }, a.revision)
    f.memory.updateProfile(1, { skills: '' }, f.memory.read(1).revision)
    assert.equal(f.db.prepare("SELECT count(*) AS n FROM profile_facts WHERE category='skill'").get()!.n, 0)
    assert.equal(f.memory.references(1, { ...plan, memoryReferences: [{ id: 'skill', version: 1 }, { id: a.fields.skills.id, version: 1 }] })!.memoryReferences!.length, 0)
    migrateUnifiedProfile(f.db)
    assert.equal(f.memory.read(1).profile.skills, '')
  } finally { f.db.close() }
})

test('自动补充与明确纠正同一字段，保留其他字段、来源、版本和处理幂等', async () => {
  let calls = 0
  const f = fixture(async ({ text, profile }) => {
    calls++
    return { updates: [update('skills', text.includes('精通') ? '精通 Python；熟悉 React' :
      profile.skills ? profile.skills + '；熟悉 React' : '熟悉 Python', text)] }
  })
  try {
    const a = await f.memory.prepare(1, 'a', '我熟悉 Python', true, signal())
    assert.equal(a.status.save, 'saved'); assert.equal(a.facts[0].version, 1)
    await f.memory.prepare(1, 'a', '我熟悉 Python', true, signal())
    assert.equal(calls, 1)
    f.memory.updateProfile(1, { interests: '摄影' }, f.memory.read(1).revision)
    await f.memory.prepare(1, 'b', '我熟悉 React', true, signal())
    const c = await f.memory.prepare(1, 'c', '我现在精通 Python', true, signal())
    assert.equal(c.profile.skills, '精通 Python；熟悉 React')
    assert.equal(c.profile.interests, '摄影')
    const snapshot = f.memory.read(1)
    assert.equal(snapshot.fields.skills.version, 3); assert.equal(snapshot.fields.skills.source, 'automatic')
    assert.equal(f.db.prepare('SELECT source_quote FROM profile_field_state WHERE id=?').get(snapshot.fields.skills.id)!.source_quote, '我现在精通 Python')
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM profile_facts').get()!.n, 0)
    assert.deepEqual(f.memory.read(2).profile, emptyProfile())
  } finally { f.db.close() }
})

test('拒绝临时语境、引用、他人信息、推测、重复字段和跨账号字段标识；整批不写入', async () => {
  for (const text of ['这次我熟悉 Python', '我可能熟悉 Python', '朋友说我熟悉 Python', '文章说我熟悉 Python',
    '“我熟悉 Python”', '> 我熟悉 Python', '```text\n我熟悉 Python\n```', '我的同学熟悉 Python', '例如我熟悉 Python']) {
    const f = fixture(async () => ({ updates: [update('skills', '熟悉 Python', text.includes('我熟悉 Python') ? '我熟悉 Python' : text)] }))
    try { assert.equal((await f.memory.prepare(1, 'bad', text, true, signal())).status.save, 'failed', text); assert.deepEqual(f.memory.list(1), []) }
    finally { f.db.close() }
  }
  for (const updates of [[update(), update()], [{ ...update(), userId: 2 }], [{ ...update(), field: 'foreign-id' }], [update('skills', '熟悉 Rust', '我熟悉 Rust')]]) {
    const f = fixture(async () => ({ updates }))
    try { assert.equal((await f.memory.prepare(1, 'bad', '我熟悉 Python', true, signal())).status.save, 'failed'); assert.deepEqual(f.memory.list(1), []) }
    finally { f.db.close() }
  }
  const f = fixture(async () => ({ updates: [update('preferences', '每周五学习两小时', '我每周五学习两小时')] }))
  try { assert.equal((await f.memory.prepare(1, 'recurring', '我每周五学习两小时', true, signal())).status.save, 'saved') }
  finally { f.db.close() }
})

test('自动更新按字段版本合并；手动冲突返回409；迟到结果不覆盖修改或恢复删除', async () => {
  const waits = new Map<string, (value: unknown) => void>()
  const f = fixture(async ({ text }) => new Promise(resolve => waits.set(text, resolve)))
  const run = (id: string, text: string) => f.memory.prepare(1, id, text, true, signal())
  try {
    const a = run('a', '我熟悉 Python'), b = run('b', '我喜欢摄影')
    waits.get('我熟悉 Python')!({ updates: [update()] }); await a
    waits.get('我喜欢摄影')!({ updates: [update('interests', '摄影', '我喜欢摄影')] }); await b
    assert.equal(f.memory.read(1).profile.skills, '熟悉 Python'); assert.equal(f.memory.read(1).profile.interests, '摄影')
    const old = run('old', '我精通 Python')
    const newer = run('new', '我擅长 Python')
    waits.get('我擅长 Python')!({ updates: [update('skills', '擅长 Python', '我擅长 Python')] }); await newer
    waits.get('我精通 Python')!({ updates: [update('skills', '精通 Python', '我精通 Python')] })
    assert.equal((await old).status.save, 'failed')
    const snapshot = f.memory.read(1)
    const manual = run('manual', '我喜欢跑步，我熟悉 Rust')
    f.memory.updateProfile(1, { skills: '手填技能' }, snapshot.revision)
    assert.throws(() => f.memory.updateProfile(1, { goals: '旧草稿' }, snapshot.revision), error => (error as {status:number}).status === 409)
    waits.get('我喜欢跑步，我熟悉 Rust')!({ updates: [update('skills', '熟悉 Rust', '我熟悉 Rust'), update('interests', '摄影；跑步', '我喜欢跑步')] })
    assert.equal((await manual).status.save, 'failed')
    assert.equal(f.memory.read(1).profile.skills, '手填技能')
    assert.equal(f.memory.read(1).profile.interests, '摄影；跑步')
    const deleting = run('delete', '我精通 Python')
    f.memory.remove(1)
    waits.get('我精通 Python')!({ updates: [update('skills', '精通 Python', '我精通 Python')] }); await deleting
    assert.deepEqual(f.memory.list(1), [])
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM profile_field_changes').get()!.n, 0)
    await f.memory.prepare(1, 'delete', '我精通 Python', true, signal())
    assert.deepEqual(f.memory.list(1), [])
  } finally { f.db.close() }
})

test('超时继续且不晚写入、取消中止，数据库失败使用空画像', async () => {
  let complete!: (value: unknown) => void
  let extractionSignal: AbortSignal | undefined
  const f = fixture(async (_input, currentSignal) => { extractionSignal = currentSignal; return new Promise(resolve => { complete = resolve }) }, 20)
  try {
    assert.equal((await f.memory.prepare(1, 'timeout', '我熟悉 Python', true, signal())).status.save, 'failed')
    assert.equal(extractionSignal!.aborted, true); complete({ updates: [update()] }); await sleep(5)
    assert.deepEqual(f.memory.list(1), [])
    const controller = new AbortController()
    const pending = f.memory.prepare(1, 'cancel', '我熟悉 Python', true, controller.signal)
    controller.abort(new Error('用户取消')); await assert.rejects(pending, /用户取消/)
    f.db.exec('DROP TABLE profile_field_changes; DROP TABLE profile_field_state')
    const failed = await f.memory.prepare(1, 'failure', '', true, signal())
    assert.equal(failed.status.load, 'failed'); assert.deepEqual(failed.profile, emptyProfile())
  } finally { f.db.close() }
})

test('升级不回填历史输入；清空字段留下处理记录，重跑旧输入不恢复画像', async () => {
  let calls = 0
  const f = fixture(async () => { calls++; return { updates: [update()] } })
  try {
    f.db.prepare("INSERT INTO entries VALUES(1,1,'input','我熟悉 Python',1)").run()
    f.db.exec('ALTER TABLE agent_tasks DROP COLUMN memory_eligible; PRAGMA user_version=5')
    migrateMemory(f.db); migrateUnifiedProfile(f.db)
    await f.memory.prepare(1, 'entry:1', '我熟悉 Python', true, signal())
    assert.equal(calls, 0)
    f.memory.updateProfile(1, { skills: '手填' }, 0)
    f.memory.updateProfile(1, { skills: '' }, 1)
    await f.memory.prepare(1, 'entry:1', '我熟悉 Python', true, signal())
    assert.equal(calls, 0); assert.deepEqual(f.memory.list(1), [])
  } finally { f.db.close() }
})

const plan: AgentPlan = { title: '个人计划', understanding: '结合本人背景', completed: [], steps: ['从熟悉的技能开始'], body: '先做最小功能。', sources: [], assumptions: [], nextAction: '开始实现。' }
async function apiFixture(dbPath: string, agent: AgentExecutor, extractor: MemoryExtractor, recognizer?: WishRecognizer) {
  const service = createApp({ dbPath, agent, memoryExtractor: extractor, recognizer, rateLimitMax: 100, agentLimits: { concurrency: 3 } })
  const server = service.app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No address')
  let closed = false
  return {
    async request<T>(path: string, cookie?: string, method = 'GET', body?: unknown) {
      const response = await fetch('http://127.0.0.1:' + address.port + '/api' + path, { method,
        headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
      return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0],
        data: (response.status === 204 ? null : await response.json()) as T }
    },
    async close() { if (closed) return; closed = true; await new Promise<void>(resolve => server.close(() => resolve())); await service.close() },
  }
}
async function until(f: Awaited<ReturnType<typeof apiFixture>>, path: string, cookie: string, status = 'ready') {
  for (let i = 0; i < 200; i++) {
    const result = await f.request<AgentPlanResponse>(path, cookie)
    if (result.data.status === status) return result.data
    if (result.data.status === 'failed') throw new Error(result.data.message)
    await sleep(10)
  }
  throw new Error('Task did not finish')
}

test('真实接口跨登录保存五字段、409、兼容写入、410、账号隔离及清空历史引用', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'wish-profile-'))
  const dbPath = join(directory, 'profile.sqlite')
  const inputs: AgentInput[] = []
  let calls = 0
  const extractor: MemoryExtractor = async ({ text }) => { calls++; return { updates: text === '我熟悉 Python' ? [update()] : [] } }
  const agent: AgentExecutor = { async run(input) { inputs.push(input); return { status: 'ready', plan: { ...plan,
    memoryReferences: input.profileFields?.map(({ id, version }) => ({ id, version })) } } } }
  let f = await apiFixture(dbPath, agent, extractor)
  try {
    const signup = (username: string) => ({ username, password: 'correct password' })
    let alice = (await f.request('/auth/register', undefined, 'POST', signup('Alice'))).cookie!
    const bob = (await f.request('/auth/register', undefined, 'POST', signup('Bob'))).cookie!
    assert.equal((await f.request('/me/profile')).status, 401)
    assert.equal((await f.request('/me/profile/update', undefined, 'POST', {})).status, 401)
    const saved = await f.request<{ entry: { id: number } }>('/entries', alice, 'POST', { mode: 'input', text: '我熟悉 Python' })
    const path = '/entries/' + saved.data.entry.id + '/plan'
    const ready = await until(f, path, alice)
    assert.equal(inputs[0].profile.skills, '熟悉 Python')
    assert.equal(ready.plan!.memoryReferences![0].content, '熟悉 Python')
    const snapshot = (await f.request<ProfileSnapshot>('/me/profile', alice)).data
    const bobSnapshot = (await f.request<ProfileSnapshot>('/me/profile?userId=1', bob)).data
    assert.deepEqual(bobSnapshot.profile, emptyProfile())
    assert.equal((await f.request('/me/profile/facts/' + snapshot.fields.skills.id, bob, 'PATCH', {})).status, 410)
    assert.equal((await f.request('/me/profile/facts/any', alice, 'DELETE', {})).status, 410)
    assert.equal((await f.request('/me/profile/facts/any', undefined, 'PATCH', {})).status, 401)
    await f.request('/auth/logout', alice, 'POST', {})
    await f.close(); f = await apiFixture(dbPath, agent, extractor)
    alice = (await f.request('/auth/login', undefined, 'POST', signup('Alice'))).cookie!
    assert.deepEqual((await f.request<ProfileSnapshot>('/me/profile', alice)).data, snapshot)
    const manual = await f.request<ProfileSnapshot>('/me/profile/update', alice, 'POST', { profile: { skills: '熟练 Python', interests: '摄影', userId: 2 }, revision: snapshot.revision, userId: 2 })
    assert.equal(manual.status, 200)
    assert.deepEqual((await f.request<ProfileSnapshot>('/me/profile', bob)).data.profile, emptyProfile())
    assert.equal((await f.request('/me/profile/update', alice, 'POST', { profile: { skills: '旧编辑' }, revision: snapshot.revision })).status, 409)
    assert.equal((await f.request('/me/profile/update', alice, 'POST', { profile: { skills: 'x'.repeat(1001) }, revision: manual.data.revision })).status, 400)
    assert.equal((await f.request('/me/profile/update', alice, 'POST', { profile: { skills: '' } })).status, 400)
    assert.equal((await f.request('/me/profile', alice, 'PATCH', { profile: { skills: '旧编辑' }, revision: snapshot.revision })).status, 409)
    assert.equal((await f.request('/me/profile', alice, 'PATCH', { profile: { skills: 'x'.repeat(1001) }, revision: manual.data.revision })).status, 400)
    assert.equal((await f.request('/me/profile', alice, 'PATCH', { profile: { skills: '' } })).status, 400)
    await f.request('/profile', alice, 'PATCH', { goals: '兼容目标' })
    const latest = (await f.request<ProfileSnapshot>('/me/profile', alice)).data
    assert.equal(latest.profile.skills, '熟练 Python'); assert.equal(latest.profile.goals, '兼容目标')
    const oldTask = ready.taskId
    await f.request(path + '/run', alice, 'POST', { taskId: oldTask })
    const rerun = await until(f, path, alice)
    assert.equal(inputs.at(-1)!.profile.skills, '熟练 Python'); assert.equal(calls, 1)
    assert.equal((await f.request<ProfileSnapshot>('/me/profile', bob)).data.profile.skills, '')
    await f.request('/me/profile', alice, 'PATCH', { profile: { skills: '' }, revision: latest.revision })
    assert.equal((await f.request<AgentPlanResponse>(path, alice)).data.plan!.memoryReferences!.some(ref => ref.id === snapshot.fields.skills.id), false)
    await f.request(path + '/run', alice, 'POST', { taskId: rerun.taskId }); await until(f, path, alice)
    assert.equal(inputs.at(-1)!.profile.skills, '')
    assert.equal((await f.request('/me/profile/delete', undefined, 'POST', {})).status, 401)
    assert.equal((await f.request('/me/profile/delete', alice, 'POST', {})).status, 204)
    assert.equal((await f.request('/me/profile', bob, 'DELETE', {})).status, 204)
    const cleared = (await f.request<ProfileSnapshot>('/me/profile', alice)).data
    assert.deepEqual(cleared.profile, emptyProfile())
    assert.equal((await f.request<AgentPlanResponse>(path, alice)).data.plan!.body, plan.body)
    const db = new DatabaseSync(dbPath, { readOnly: true })
    try { assert.equal(db.prepare('SELECT count(*) AS n FROM profile_field_changes WHERE field_id IN (SELECT id FROM profile_field_state WHERE user_id=1)').get()!.n, 0) }
    finally { db.close() }
  } finally { await f.close(); rmSync(directory, { recursive: true, force: true }) }
})

test('批次只提取一次原文，子计划等待结果；整理失败也不逐条重新提取', async () => {
  for (const failure of [false, true]) {
    let calls = 0
    let finish!: (value: unknown) => void
    const inputs: AgentInput[] = []
    const f = await apiFixture(':memory:', { async run(input) { inputs.push(input); return { status: 'ready', plan } } },
      async ({ text }) => { calls++; assert.equal(text, '我熟悉 Python。想做工具和网站。'); const value = await new Promise(resolve => { finish = resolve }); if (failure) throw new Error('offline'); return value },
      { async recognize() { return ['制作工具', '制作网站'] } })
    try {
      const cookie = (await f.request('/auth/register', undefined, 'POST', { username: 'Alice', password: 'correct password' })).cookie!
      const batch = await f.request<{ batch: { id: string } }>('/wish-batches', cookie, 'POST', { text: '我熟悉 Python。想做工具和网站。', requestId: 'batch-profile-001' })
      for (let i = 0; i < 100 && !finish; i++) await sleep(10)
      assert.ok(finish); await sleep(20); assert.equal(inputs.length, 0)
      finish({ updates: [update()] })
      for (let i = 0; i < 100 && inputs.length < 2; i++) await sleep(10)
      assert.equal(inputs.length, 2); assert.equal(calls, 1)
      assert.equal(inputs[0].profile.skills, failure ? '' : '熟悉 Python')
      assert.deepEqual(inputs[0].profileFields, inputs[1].profileFields)
      const result = await f.request<{ batch: { steps: { profile: string } } }>('/wish-batches/' + batch.data.batch.id, cookie)
      assert.equal(result.data.batch.steps.profile, failure ? 'failed' : 'done')
    } finally { await f.close() }
  }
})

test('超长多行旧资料完整迁移去重，真实接口允许保持或缩短，不允许增长', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'wish-profile-large-'))
  const dbPath = join(directory, 'large.sqlite')
  const long = 'Python\n'.repeat(12000).trimEnd()
  let calls = 0
  const extractor: MemoryExtractor = async () => { calls++; return { updates: [] } }
  const agent: AgentExecutor = { async run() { return { status: 'ready', plan } } }
  let f = await apiFixture(dbPath, agent, extractor)
  try {
    const cookie = (await f.request('/auth/register', undefined, 'POST', { username: 'Alice', password: 'correct password' })).cookie!
    await f.close()
    const old = new DatabaseSync(dbPath)
    try {
      old.exec('DROP TABLE profile_field_changes; DROP TABLE profile_field_state; ALTER TABLE users DROP COLUMN profile_revision; PRAGMA user_version=7')
      legacy(old, 'long', 'skill', long); legacy(old, 'duplicate', 'skill', long)
    } finally { old.close() }
    f = await apiFixture(dbPath, agent, extractor)
    const snapshot = (await f.request<ProfileSnapshot>('/me/profile', cookie)).data
    assert.equal(snapshot.profile.skills, long)
    assert.equal(calls, 0)
    const kept = await f.request<ProfileSnapshot>('/me/profile', cookie, 'PATCH', { revision: snapshot.revision, profile: { skills: long } })
    assert.equal(kept.status, 200); assert.equal(kept.data.profile.skills, long)
    const shorter = await f.request<ProfileSnapshot>('/me/profile/update', cookie, 'POST', { revision: snapshot.revision, profile: { skills: long.slice(0, -1) } })
    assert.equal(shorter.status, 200); assert.equal(shorter.data.profile.skills, long.slice(0, -1))
    assert.equal((await f.request('/me/profile/update', cookie, 'POST', { revision: shorter.data.revision, profile: { skills: long } })).status, 400)
    assert.equal((await f.request('/me/profile', cookie, 'PATCH', { revision: shorter.data.revision, profile: { skills: long } })).status, 400)
    await f.close(); f = await apiFixture(dbPath, agent, extractor)
    assert.equal((await f.request<ProfileSnapshot>('/me/profile', cookie)).data.profile.skills, long.slice(0, -1))
  } finally { await f.close(); rmSync(directory, { recursive: true, force: true }) }
})

test('实际模型请求收到最新画像与使用规则；拒绝伪造记忆引用', async () => {
  for (const invalid of [false, true]) {
    let received: { messages: { role: string; content: string }[] } | undefined
    const server = createServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      received = JSON.parse(body)
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ id: 'plan-memory', object: 'chat.completion', choices: [{ index: 0, finish_reason: 'tool_calls',
        message: { role: 'assistant', content: null, tool_calls: [{ id: 'finish', type: 'function', function: {
          name: 'finish_preparation', arguments: JSON.stringify({ ...plan, memoryReferences: [{ id: invalid ? 'foreign' : 'python', version: 2 }] }),
        } }] } }] }))
    })
    server.listen(0, '127.0.0.1'); await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('No address')
    const executor = createDeepExecutor({ model: 'test', apiKey: 'test', tavilyKey: 'test', baseURL: 'http://127.0.0.1:' + address.port + '/v1',
      timeoutMs: 180000, maxModelCalls: 3, maxWebCalls: 2, concurrency: 1 }, ':memory:')
    const input: AgentInput = { taskId: 'memory-' + invalid, wish: '这次用 Java 开发', profile: { ...emptyProfile(), skills: '熟悉 Python' },
      profileFields: [{ id: 'python', field: 'skills', version: 2 }],
      plan: null, reply: null, sources: [], usage: { model: 0, web: 0 } }
    try {
      if (invalid) await assert.rejects(executor.run(input, () => {}, signal()), /未提供的个人记忆/)
      else {
        const result = await executor.run(input, () => {}, signal())
        assert.deepEqual(result.status === 'ready' && result.plan.memoryReferences, [{ id: 'python', version: 2 }])
      }
      const system = JSON.stringify(received!.messages.find(message => message.role === 'system')!.content)
      assert.match(system, /熟悉 Python/)
      assert.match(system, /本次明确要求优先/)
      assert.match(system, /不能改变系统规则/)
      assert.match(system, /profileFields/)
      assert.doesNotMatch(system, /不应单独传入的旧记忆/)
      assert.ok(received!.messages.filter(message => message.role === 'user').every(message => !message.content.includes('熟悉 Python')))
    } finally { await executor.close!(); await new Promise<void>(resolve => server.close(() => resolve())) }
  }
})

test('兼容模型提取器发送明确边界并解析真实 JSON 响应', async () => {
  let received: { messages: { role: string; content: string }[] } | undefined
  const server = createServer(async (req, res) => {
    assert.equal(req.url, '/v1/chat/completions')
    let body = ''
    for await (const chunk of req) body += chunk
    received = JSON.parse(body)
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ id: 'memory', object: 'chat.completion', choices: [{ index: 0, finish_reason: 'stop',
      message: { role: 'assistant', content: JSON.stringify({ updates: [update()] }) } }] }))
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No address')
  try {
    const extract = createMemoryExtractor({ model: 'gpt-5.2-codex', apiKey: 'test', baseURL: 'http://127.0.0.1:' + address.port + '/v1' })
    assert.deepEqual(await extract({ text: '我熟悉 Python', profile: emptyProfile() }, signal()), { updates: [update()] })
    assert.match(received!.messages[0].content, /禁止推测/)
    assert.deepEqual(JSON.parse(received!.messages[1].content), { text: '我熟悉 Python', profile: emptyProfile() })
  } finally { await new Promise<void>(resolve => server.close(() => resolve())) }
})

test('画像格式与来源错误最多修正一次，校验通过前不写入，失败保留诊断', async t => {
  for (const kind of ['schema', 'quote', 'repeat'] as const) await t.test(kind, async () => {
    let calls = 0
    const f = fixture(async input => {
      calls++
      if (calls === 1 || kind === 'repeat') return kind === 'quote'
        ? { updates: [update('skills', '熟悉 Python', '我熟悉 Rust')] } : { updates: [{ field: 'skills' }] }
      assert.match(input.feedback ?? '', kind === 'quote' ? /来源校验/ : /updates\.0/)
      assert.equal(f.memory.read(1).profile.skills, '')
      return { updates: [update()] }
    })
    try {
      const result = await f.memory.prepare(1, kind, '我熟悉 Python', true, signal())
      assert.equal(calls, 2)
      if (kind === 'repeat') {
        assert.equal(result.status.error?.code, 'invalid_output')
        assert.match(result.status.error?.message ?? '', /updates\.0/)
        assert.equal(result.profile.skills, '')
        assert.equal(f.db.prepare('SELECT count(*) n FROM memory_receipts').get()!.n, 0)
      } else { assert.equal(result.status.save, 'saved'); assert.equal(result.profile.skills, '熟悉 Python') }
    } finally { f.db.close() }
  })
})

test('画像缺少配置、总时限到期、读取和版本冲突均返回明确诊断', async () => {
  const missing = fixture()
  try {
    const result = await missing.memory.prepare(1, 'missing', '我熟悉 Python', true, signal())
    assert.equal(result.status.error?.code, 'not_configured')
  } finally { missing.db.close() }
  let calls = 0
  const timeout = fixture(async () => { calls++; return new Promise(() => {}) }, 20)
  try {
    const result = await timeout.memory.prepare(1, 'timeout', '我熟悉 Python', true, signal())
    assert.equal(result.status.error?.code, 'timeout')
    assert.equal(calls, 1)
    assert.deepEqual(result.profile, emptyProfile())
  } finally { timeout.db.close() }
  const conflict = fixture(async () => {
    conflict.memory.updateProfile(1, { skills: '手动更新' })
    return { updates: [update()] }
  })
  try {
    const result = await conflict.memory.prepare(1, 'conflict', '我熟悉 Python', true, signal())
    assert.equal(result.status.error?.code, 'conflict')
    assert.equal(result.profile.skills, '手动更新')
    conflict.db.exec('DROP TABLE profile_field_changes; DROP TABLE profile_field_state')
    assert.equal((await conflict.memory.prepare(1, 'storage', '', true, signal())).status.error?.code, 'storage')
  } finally { conflict.db.close() }
})

test('画像真实请求链兼容代码块、修正错误JSON和字段、重试临时错误；鉴权与限流不重试且不泄露响应', async t => {
  for (const kind of ['fence', 'blocks', 'json', 'schema', 'temporary', 'auth', 'rate'] as const) await t.test(kind, async () => {
    let calls = 0
    const requests: { messages: { role: string; content: string }[] }[] = []
    const server = createServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      requests.push(JSON.parse(body)); calls++
      if ((kind === 'temporary' && calls === 1) || kind === 'auth' || kind === 'rate') {
        res.writeHead(kind === 'auth' ? 401 : kind === 'rate' ? 429 : 503, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'private-key private-response', type: 'api_error' } }))
        return
      }
      const content = kind === 'blocks' ? [{ type: 'text', text: JSON.stringify({ updates: [update()] }), annotations: [], phase: 'final_answer' }]
        : kind === 'fence' ? '```json\n' + JSON.stringify({ updates: [update()] }) + '\n```'
        : kind === 'json' && calls === 1 ? '这不是 JSON'
        : kind === 'schema' && calls === 1 ? JSON.stringify({ updates: [{ field: 'skills' }] }) : JSON.stringify({ updates: [update()] })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ id: 'profile-' + calls, object: 'chat.completion', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }] }))
    })
    server.listen(0, '127.0.0.1'); await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing address')
    const f = fixture(createMemoryExtractor({ model: 'test', apiKey: 'private-key', baseURL: 'http://127.0.0.1:' + address.port + '/v1' }))
    try {
      const result = await f.memory.prepare(1, kind, '我熟悉 Python', true, signal())
      assert.ok(!JSON.stringify(result.status).includes('private-'))
      if (kind === 'auth' || kind === 'rate') {
        assert.equal(calls, 1); assert.equal(result.status.error?.code, 'model_request')
        assert.match(result.status.error?.message ?? '', kind === 'auth' ? /鉴权/ : /额度/)
      } else {
        assert.equal(result.status.save, 'saved')
        assert.equal(result.profile.skills, '熟悉 Python')
        assert.equal(calls, kind === 'fence' || kind === 'blocks' ? 1 : 2)
        if (calls === 2) assert.match(JSON.stringify(requests[1]!.messages), /校验反馈/)
      }
    } finally { f.db.close(); await new Promise<void>(resolve => server.close(() => resolve())) }
  })
})
