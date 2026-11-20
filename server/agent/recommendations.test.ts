import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { once } from 'node:events'
import { historicalRecommendations } from '../recommendations.ts'
import { createApp } from '../app.ts'
import type { AgentPlan, AgentPlanResponse, Entry, HistoricalRecommendation } from '../../shared/types.ts'

const plan: AgentPlan = { title: '完整英语学习计划', understanding: '', completed: [], steps: ['每天练习'], body: '学习计划原文', sources: [], assumptions: [], nextAction: '开始练习' }

function fixture() {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE entries(id INTEGER PRIMARY KEY,user_id INTEGER,mode TEXT,text TEXT,created_at INTEGER);
    CREATE TABLE wish_deletions(entry_id INTEGER PRIMARY KEY,user_id INTEGER,created_at INTEGER);
    CREATE TABLE ideas(id TEXT PRIMARY KEY,user_id INTEGER,content TEXT,source_entry_id INTEGER,created_at INTEGER);
    CREATE TABLE plan_idea_sources(entry_id INTEGER,user_id INTEGER,idea_id TEXT);
    CREATE TABLE idea_plan_requests(entry_id INTEGER,user_id INTEGER);
    CREATE TABLE agent_tasks(id TEXT PRIMARY KEY,entry_id INTEGER,user_id INTEGER,status TEXT,plan TEXT,created_at INTEGER,updated_at INTEGER);`)
  function entry(id: number, createdAt: number, userId = 1, mode = 'input') {
    db.prepare('INSERT INTO entries VALUES(?,?,?,?,?)').run(id, userId, mode, '原文' + id, createdAt)
  }
  function task(id: string, entryId: number, completedAt: number, saved: AgentPlan = plan, status = 'ready', userId = 1) {
    db.prepare('INSERT INTO agent_tasks VALUES(?,?,?,?,?,?,?)').run(id, entryId, userId, status, JSON.stringify(saved), completedAt, completedAt)
  }
  function mention(id: number, time: number, ids: number[], status = 'ready', overview = true) {
    entry(id, time, 1, 'output')
    task('output-' + id, id, time, { ...plan, relatedEntries: ids.map(entryId => ({ entryId, reason: '相关' })),
      ...(overview ? { overview: ids.map(entryId => ({ type: 'plan' as const, label: '学习', entryId })) } : {}) }, status)
  }
  return { db, entry, task, mention, read: () => historicalRecommendations(db, 1, 1000) }
}

test('推荐最多三条：等权考虑记录时间与最终输出提及时间；展示只读且排序稳定', () => {
  const f = fixture()
  try {
    for (const [id, time] of [[1, 100], [2, 200], [3, 300], [4, 400], [5, 500]]) {
      f.entry(id!, time!); f.task('saved-' + id, id!, time! + 1)
    }
    assert.deepEqual(f.read().map(r => r.id), ['entry:1', 'entry:2', 'entry:3'])
    f.mention(10, 950, [1])
    assert.deepEqual(f.read().map(r => r.id), ['entry:2', 'entry:3', 'entry:4'])
    f.mention(11, 990, [2, 3, 4], 'failed')
    f.mention(12, 999, [2, 3, 4], 'running')
    assert.deepEqual(f.read().map(r => r.id), ['entry:2', 'entry:3', 'entry:4'])
    const changes = f.db.prepare('SELECT total_changes() AS count').get()!.count
    assert.deepEqual(f.read(), f.read())
    assert.equal(f.db.prepare('SELECT total_changes() AS count').get()!.count, changes)
    // Legacy output without overview still has verifiable structured references.
    f.mention(13, 999, [2], 'ready', false)
    assert.deepEqual(f.read().map(r => r.id), ['entry:3', 'entry:4', 'entry:5'])
  } finally { f.db.close() }
})

test('相同提及时间优先较早记录，相同创建时间优先较久未提及，同分使用稳定编号', () => {
  const f = fixture()
  try {
    f.entry(1, 100); f.entry(2, 200); f.entry(3, 200)
    for (const id of [1, 2, 3]) f.task('saved-' + id, id, 210)
    f.mention(10, 900, [1, 2, 3])
    assert.deepEqual(f.read().map(r => r.entryId), [1, 2, 3])
    f.mention(11, 990, [2])
    assert.deepEqual(f.read().map(r => r.entryId), [1, 3, 2])
  } finally { f.db.close() }
})

test('原文与灵感计划关联去重、删除后不复活；其他账号、情境和无完整计划不推荐', () => {
  const f = fixture()
  try {
    assert.deepEqual(f.read(), [])
    f.entry(1, 100); f.entry(2, 200); f.entry(3, 300, 2); f.entry(4, 400); f.entry(5, 500)
    f.task('original', 1, 110); f.task('collection', 2, 210); f.task('foreign', 3, 310, plan, 'ready', 2)
    f.task('draft', 4, 410, plan, 'failed'); f.task('empty', 5, 510, { ...plan, body: '' })
    f.db.prepare('INSERT INTO ideas VALUES(?,?,?,?,?)').run('english', 1, '我想花时间学英语', 1, 150)
    for (const entryId of [1, 2]) f.db.prepare('INSERT INTO plan_idea_sources VALUES(?,?,?)').run(entryId, 1, 'english')
    f.db.prepare('INSERT INTO idea_plan_requests VALUES(?,?)').run(2, 1)
    assert.deepEqual(f.read(), [{ id: 'english', text: '我想花时间学英语', entryId: 2, taskId: 'collection' }])
    // A later failed attempt must not replace the saved complete plan link.
    f.task('failed-rerun', 2, 600, plan, 'failed')
    assert.equal(f.read()[0]!.taskId, 'collection')
    f.db.prepare('DELETE FROM ideas WHERE id=?').run('english')
    assert.deepEqual(f.read(), [])
  } finally { f.db.close() }
})

test('单独保存的灵感通过组合计划推荐原文；提及任一关联计划均更新排序', () => {
  const f = fixture()
  try {
    f.entry(1, 100); f.task('saved-1', 1, 101)
    f.entry(2, 400); f.task('saved-2', 2, 401)
    f.db.prepare('INSERT INTO ideas VALUES(?,?,?,?,?)').run('standalone', 1, '单独灵感的原文', null, 50)
    f.db.prepare('INSERT INTO plan_idea_sources VALUES(?,?,?)').run(2, 1, 'standalone')
    f.db.prepare('INSERT INTO idea_plan_requests VALUES(?,?)').run(2, 1)
    assert.deepEqual(f.read().map(r => r.id), ['standalone', 'entry:1'])
    f.mention(10, 950, [2])
    assert.deepEqual(f.read().map(r => r.id), ['entry:1', 'standalone'])
  } finally { f.db.close() }
})

test('真实推荐接口要求登录、隔离账号；链接能只读打开原计划', async () => {
  let calls = 0
  const service = createApp({ dbPath: ':memory:', rateLimitMax: 100, agent: { async run() { calls++; return { status: 'ready', plan } } } })
  const server = service.app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing address')
  const baseURL = `http://127.0.0.1:${address.port}/api`
  async function request<T>(path: string, cookie?: string, body?: unknown) {
    const response = await fetch(baseURL + path, {
      method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    return { status: response.status, data: await response.json() as T, cookie: response.headers.get('set-cookie')?.split(';')[0] }
  }
  try {
    assert.equal((await request('/recommendations')).status, 401)
    const alice = await request('/auth/register', undefined, { username: 'recommend-alice', password: 'test password' })
    const bob = await request('/auth/register', undefined, { username: 'recommend-bob', password: 'test password' })
    assert.deepEqual((await request<{ recommendations: HistoricalRecommendation[] }>('/recommendations', alice.cookie)).data.recommendations, [])
    const saved = await request<{ entry: Entry }>('/entries', alice.cookie, { mode: 'input', text: '我想花时间学英语' })
    let ready: AgentPlanResponse | undefined
    for (let i = 0; i < 100; i++) {
      ready = (await request<AgentPlanResponse>(`/entries/${saved.data.entry.id}/plan`, alice.cookie)).data
      if (ready.status === 'ready') break
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    assert.equal(ready?.status, 'ready')
    const result = await request<{ recommendations: HistoricalRecommendation[] }>('/recommendations', alice.cookie)
    assert.equal(result.status, 200)
    assert.deepEqual(result.data.recommendations, [{ id: 'entry:' + saved.data.entry.id, text: saved.data.entry.text, entryId: saved.data.entry.id, taskId: ready!.taskId }])
    assert.deepEqual((await request<{ recommendations: HistoricalRecommendation[] }>('/recommendations', bob.cookie)).data.recommendations, [])
    const link = '/view/agent-runs/' + result.data.recommendations[0]!.taskId
    assert.equal((await request<{ plan: AgentPlan }>(link, alice.cookie)).data.plan.body, plan.body)
    assert.equal((await request(link, bob.cookie)).status, 404)
    assert.equal(calls, 1)
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); await service.close() }
})
