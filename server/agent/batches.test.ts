import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createApp } from '../app.ts'
import { createBatchService, migrateBatches, migrateBatchProgress } from '../batches.ts'
import { wishMemory } from './situation.ts'
import type { AgentPlan, WishBatch, Entry, AgentStatus } from '../../shared/types.ts'
import { emptyProfile } from '../../shared/types.ts'

const plan: AgentPlan = { title: '初步方案', understanding: '准备愿望', completed: [], steps: ['开始练习'], body: '完整方案'.repeat(1000),
  sources: [{ title: '资料', url: 'https://example.org/saved' }], assumptions: ['时间尚待确认'], nextAction: '开始' }
async function fixture(options: Partial<Parameters<typeof createApp>[0]> = {}) {
  const service = createApp({ dbPath: ':memory:', rateLimitMax: 100, ...options })
  const server = service.app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing server')
  const baseURL = 'http://127.0.0.1:' + address.port + '/api'
  async function request(path: string, cookie?: string, body?: unknown) {
    const res = await fetch(baseURL + path, { method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
    const data = await res.json() as { batch: WishBatch; batches: WishBatch[]; entries: Entry[]; entry: Entry; status: AgentStatus; nextCursor: string | null }
    return { status: res.status, data, cookie: res.headers.get('set-cookie')?.split(';')[0] }
  }
  return { request, async register(username = 'Alice') { return (await request('/auth/register', undefined, { username, password: 'test-password' })).cookie! },
    async close() { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); await service.close() } }
}
async function until(read: () => Promise<{ data: { batch: WishBatch } }>, status: WishBatch['status']) {
  for (let i = 0; i < 200; i++) {
    const { data } = await read()
    if (data.batch.status === status) return data.batch
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('Batch did not reach ' + status)
}

test('批次异步识别、幂等、独立准备、账号隔离及全历史检索', async () => {
  let release!: (value: string[]) => void
  let calls = 0
  const executed: string[] = []
  const f = await fixture({ recognizer: { recognize: async () => { calls++; return new Promise(resolve => { release = resolve }) } },
    agent: { async run(input) {
      assert.equal(input.background, true)
      executed.push(input.wish)
      if (input.wish === '目标1') throw new Error('one wish fails')
      return { status: 'ready', plan }
    } } })
  try {
    const alice = await f.register(), bob = await f.register('Bobby')
    const body = { text: '30 个独立目标', requestId: 'batch-request-1' }
    const saved = await f.request('/wish-batches', alice, body)
    assert.equal(saved.status, 202)
    const id = saved.data.batch.id
    assert.equal((await f.request('/wish-batches', alice, body)).data.batch.id, id)
    assert.equal((await f.request('/wish-batches', alice, { ...body, text: '另一段' })).status, 409)
    assert.equal((await f.request('/wish-batches/' + id, bob)).status, 404)
    assert.equal((await f.request('/wish-batches/' + id + '/retry', bob, {})).status, 404)
    assert.equal((await f.request('/wish-batches', bob)).data.batches.length, 0)
    assert.equal((await f.request('/wish-batches')).status, 401)
    assert.equal((await f.request('/entries', alice)).data.entries.length, 0)
    release(Array.from({ length: 30 }, (_, i) => '目标' + i))
    const batch = await until(() => f.request('/wish-batches/' + id, alice), 'ready')
    assert.equal(batch.entries.length, 30)
    assert.equal(calls, 1)
    for (let i = 0; i < 200 && executed.length < 30; i++) await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(executed.length, 30)
    const failed = await f.request('/entries/' + batch.entries[1]!.id + '/plan', alice)
    assert.equal(failed.data.status, 'failed')
    assert.equal((await f.request('/entries/' + batch.entries[29]!.id + '/plan', alice)).data.status, 'ready')
    assert.equal((await f.request('/wish-batches', alice, body)).data.batch.entries.length, 30)
    assert.equal((await f.request('/entries', alice)).data.entries.length, 30)
  } finally { await f.close() }
})

test('识别校验、原文保留、失败重试、未配置与2000字限制', async () => {
  let wishes: string[] = []
  const f = await fixture({ recognizer: { async recognize() { return wishes } } })
  try {
    const cookie = await f.register()
    for (const text of ['', ' '.repeat(5), '字'.repeat(2001)]) {
      assert.equal((await f.request('/wish-batches', cookie, { text, requestId: 'invalid-request' })).status, 400)
    }
    const saved = await f.request('/wish-batches', cookie, { text: '原文', requestId: 'retry-request' })
    const read = () => f.request('/wish-batches/' + saved.data.batch.id, cookie)
    assert.match((await until(read, 'failed')).error, /未识别到/)
    assert.equal((await read()).data.batch.text, '原文')
    wishes = Array.from({ length: 31 }, () => '愿望')
    await f.request('/wish-batches/' + saved.data.batch.id + '/retry', cookie, {})
    assert.match((await until(read, 'failed')).error, /超过 30/)
    wishes = ['有效目标', '']
    await f.request('/wish-batches/' + saved.data.batch.id + '/retry', cookie, {})
    assert.equal((await until(read, 'failed')).entries.length, 0)
    assert.equal((await f.request('/entries', cookie)).data.entries.length, 0)
    wishes = ['学 Python 做文件整理工具，每天一小时', '买通勤包，预算500元']
    await f.request('/wish-batches/' + saved.data.batch.id + '/retry', cookie, {})
    assert.equal((await until(read, 'ready')).entries.length, 2)
  } finally { await f.close() }
  const offline = await fixture()
  try {
    const cookie = await offline.register()
    const saved = await offline.request('/wish-batches', cookie, { text: '字'.repeat(2000), requestId: 'offline-request' })
    assert.equal(saved.status, 202)
    assert.equal(saved.data.batch.status, 'not_connected')
    assert.equal(saved.data.batch.entries.length, 0)
    assert.equal((await offline.request('/wish-batches/' + saved.data.batch.id + '/retry', cookie, {})).status, 503)
  } finally { await offline.close() }
})

test('批次重启恢复、不重复建愿望和稳定分页', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'wish-batches-'))
  const dbPath = join(directory, 'test.sqlite')
  let f = await fixture({ dbPath, recognizer: { async recognize(_text, signal) {
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  } } })
  async function waitForCompletion(id: string, cookie: string) {
    for (let i = 0; i < 200; i++) {
      const { data } = await f.request('/wish-batches/' + id, cookie)
      if (data.batch.status === 'ready' && !data.batch.processing) return
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    throw new Error('Batch did not finish all processing steps')
  }
  try {
    const cookie = await f.register()
    const saved = await f.request('/wish-batches', cookie, { text: '恢复愿望', requestId: 'restart-request' })
    await until(() => f.request('/wish-batches/' + saved.data.batch.id, cookie), 'recognizing')
    await f.close()
    f = await fixture({ dbPath, recognizer: { async recognize() { return ['恢复后的愿望'] } } })
    await waitForCompletion(saved.data.batch.id, cookie)
    for (let i = 0; i < 21; i++) {
      const next = await f.request('/wish-batches', cookie, { text: '更多目标', requestId: 'pagination-' + i })
      assert.equal(next.status, 202)
      await waitForCompletion(next.data.batch.id, cookie)
    }
    const first = (await f.request('/wish-batches', cookie)).data
    const second = (await f.request('/wish-batches?cursor=' + first.nextCursor, cookie)).data
    assert.equal(first.batches.length, 20)
    assert.equal(second.batches.length, 2)
    assert.equal(new Set([...first.batches, ...second.batches].map((b: WishBatch) => b.id)).size, 22)
    assert.equal((await f.request('/wish-batches', cookie, { text: '恢复愿望', requestId: 'restart-request' })).data.batch.entries.length, 1)
  } finally { await f.close(); rmSync(directory, { recursive: true, force: true }) }
})

test('识别超时保留原文，不合作的识别器也不阻塞关闭', async () => {
  const f = await fixture({ recognitionTimeoutMs: 20, recognizer: { recognize: () => new Promise(() => {}) } })
  try {
    const cookie = await f.register()
    const saved = await f.request('/wish-batches', cookie, { text: '超时原文', requestId: 'timeout-request' })
    const batch = await until(() => f.request('/wish-batches/' + saved.data.batch.id, cookie), 'failed')
    assert.match(batch.error, /识别超时/)
    assert.equal(batch.text, '超时原文')
    assert.equal(batch.entries.length, 0)
  } finally { await f.close() }
})

test('事务失败回滚整批；记忆读取覆盖较早记录、完整正文及其他账号隔离', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY); INSERT INTO users VALUES(1),(2);
    CREATE TABLE wish_deletions(entry_id INTEGER PRIMARY KEY,user_id INTEGER,created_at INTEGER);
    CREATE TABLE entries(id INTEGER PRIMARY KEY, user_id INTEGER, mode TEXT, text TEXT, created_at INTEGER);
    CREATE TABLE agent_tasks(id TEXT,entry_id INTEGER,user_id INTEGER,status TEXT,plan TEXT,created_at INTEGER);`)
  migrateBatches(db)
  migrateBatchProgress(db)
  let creates = 0
  const batches = createBatchService(db, { recognizer: { async recognize() { return ['一', '二'] } },
    tasks: { create(entryId, userId) {
      db.prepare('INSERT INTO agent_tasks VALUES(?,?,?,?,?,?)').run('atomic-' + entryId, entryId, userId, 'queued', null, 1)
      if (++creates === 2) throw new Error('database failure')
    }, kick() {}, get(entryId) { return { entryId, taskId: null, status: 'queued', stage: '', message: '', plan: null, question: null, sources: [], progress: [] } } } })
  try {
    const batch = batches.create(1, '一和二', 'rollback-request', emptyProfile())
    for (let i = 0; i < 100 && batches.get(batch.id, 1).status !== 'failed'; i++) await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(batches.get(batch.id, 1).status, 'failed')
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM entries').get()!.count, 0)
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM wish_batch_entries').get()!.count, 0)
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM agent_tasks').get()!.count, 0)
    for (let id = 1; id <= 40; id++) db.prepare("INSERT INTO entries VALUES(?,1,'input',?,?)").run(id, id === 1 ? '学 Python' : '其他愿望' + id, id)
    db.prepare("INSERT INTO entries VALUES(100,2,'input','他人秘密',1)").run()
    db.prepare('INSERT INTO agent_tasks VALUES(?,?,?,?,?,?)').run('saved', 1, 1, 'ready', JSON.stringify(plan), 1)
    db.prepare('INSERT INTO agent_tasks VALUES(?,?,?,?,?,?)').run('failed-later', 1, 1, 'failed', null, 2)
    const memory = wishMemory(db, 1)
    assert.equal(memory.search('Python').wishes[0]!.entryId, 1)
    assert.equal(memory.search('').wishes.length, 20)
    assert.equal(memory.search('', memory.search('').nextCursor!).wishes.length, 20)
    assert.deepEqual(memory.read(1).plan, plan)
    assert.equal(memory.read(1).status, 'failed')
    assert.throws(() => memory.read(100))
    assert.equal(memory.search('秘密').wishes.length, 0)
  } finally { await batches.close(); db.close() }
})

test('输出优先排队但不中断已执行准备，输出注入完整历史记忆', async () => {
  let release!: () => void
  const started: string[] = []
  const f = await fixture({ agent: { async run(input) {
    started.push(input.wish)
    if (input.wish === '第一项') await new Promise<void>(resolve => { release = resolve })
    if (input.situation) {
      assert.ok(input.wishMemory)
      const target = input.wishMemory.search('第一项').wishes[0]!
      assert.equal(input.wishMemory.read(target.entryId).plan?.body, plan.body)
    }
    return { status: 'ready', plan }
  } } })
  try {
    const cookie = await f.register()
    await f.request('/entries', cookie, { mode: 'input', text: '第一项' })
    for (let i = 0; i < 100 && !release; i++) await new Promise(resolve => setTimeout(resolve, 10))
    await f.request('/entries', cookie, { mode: 'input', text: '第二项' })
    const output = await f.request('/entries', cookie, { mode: 'output', text: '现在开始第一项' })
    assert.deepEqual(started, ['第一项'])
    release()
    for (let i = 0; i < 100 && started.length < 3; i++) await new Promise(resolve => setTimeout(resolve, 10))
    assert.deepEqual(started, ['第一项', '现在开始第一项', '第二项'])
    assert.equal((await f.request('/entries/' + output.data.entry.id + '/plan', cookie)).data.status, 'ready')
  } finally { release?.(); await f.close() }
})
