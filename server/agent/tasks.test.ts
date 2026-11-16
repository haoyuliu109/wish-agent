import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createApp } from '../app.ts'
import { AgentError, type AgentExecutor } from './contracts.ts'
import type { AgentPlan, AgentPlanResponse, Entry, User } from '../../shared/types.ts'

const plan: AgentPlan = { title: '活动准备', understanding: '准备一场活动', completed: ['已整理流程'], steps: ['确定时间'], body: '## 流程\n准备邀请文案与物料清单。', sources: [], assumptions: ['场地未定'], nextAction: '选择活动时间。' }
type ApiResponse = AgentPlanResponse & { entry: Entry; user: User; entries: Entry[]; error?: string }
async function fixture(agent?: AgentExecutor, dbPath = ':memory:', timeoutMs = 5000) {
  const service = createApp({ dbPath, agent, rateLimitMax: 100, agentLimits: { timeoutMs, maxModelCalls: 2 } })
  const server = service.app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing test address')
  let closed = false
  return {
    async request(path: string, method = 'GET', body?: unknown, cookie?: string) {
      const res = await fetch('http://127.0.0.1:' + address.port + '/api' + path, { method,
        headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
      return { status: res.status, data: await res.json() as ApiResponse, cookie: res.headers.get('set-cookie')?.split(';')[0] }
    },
    async close() { if (closed) return; closed = true; await new Promise<void>(resolve => server.close(() => resolve())); await service.close() },
  }
}
const signup = (username = 'Alice') => ({ username, password: 'correct password', profile: { interests: '活动筹备' } })
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
async function until(read: () => Promise<{ data: ApiResponse }>, status: AgentPlanResponse['status']) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const result = await read()
    if (result.data.status === status) return result.data
    await sleep(10)
  }
  throw new Error('Did not reach state: ' + status)
}

test('自动准备、只读查询、补充回答、重复保护、账号隔离与历史尝试', async () => {
  let calls = 0
  const agent: AgentExecutor = { async run(input, update) {
    calls++
    assert.equal(input.profile.interests, '活动筹备')
    update({ plan, note: '流程草案已保存' })
    if (!input.reply) return { status: 'waiting_user', question: { id: 'question-1', text: '活动有多少人？' } }
    assert.equal(input.reply.text, '十人')
    return { status: 'ready', plan }
  } }
  const f = await fixture(agent)
  try {
    const alice = await f.request('/auth/register', 'POST', signup())
    const bob = await f.request('/auth/register', 'POST', signup('Bob'))
    const saved = await f.request('/entries', 'POST', { mode: 'input', text: '举办一次读书会' }, alice.cookie)
    const path = '/entries/' + saved.data.entry.id + '/plan'
    const read = () => f.request(path, 'GET', undefined, alice.cookie)
    const waiting = await until(read, 'waiting_user')
    assert.equal(calls, 1)
    assert.equal(waiting.plan!.title, plan.title)
    await read(); await read()
    assert.equal(calls, 1)
    for (const action of ['', '/run', '/reply', '/cancel']) {
      assert.equal((await f.request(path + action, action ? 'POST' : 'GET', action ? { taskId: waiting.taskId, questionId: 'question-1', text: 'bad' } : undefined, bob.cookie)).status, 404)
    }
    assert.equal((await f.request(path + '/reply', 'POST', { taskId: waiting.taskId, questionId: 'old', text: '十人' }, alice.cookie)).status, 409)
    const body = { taskId: waiting.taskId, questionId: waiting.question!.id, text: '十人' }
    assert.equal((await f.request(path + '/reply', 'POST', body, alice.cookie)).status, 202)
    assert.equal((await f.request(path + '/reply', 'POST', body, alice.cookie)).status, 409)
    const ready = await until(read, 'ready')
    assert.equal(calls, 2)
    const rerun = await f.request(path + '/run', 'POST', { taskId: ready.taskId }, alice.cookie)
    assert.equal(rerun.status, 202)
    assert.notEqual(rerun.data.taskId, ready.taskId)
    const repeated = await f.request(path + '/run', 'POST', { taskId: ready.taskId }, alice.cookie)
    assert.equal(repeated.data.taskId, rerun.data.taskId)
    const secondWait = await until(read, 'waiting_user')
    assert.equal((await f.request(path + '/cancel', 'POST', { taskId: secondWait.taskId }, alice.cookie)).data.status, 'cancelled')
    assert.equal((await read()).data.plan!.title, plan.title)
    const context = await f.request('/entries', 'POST', { mode: 'output', text: '现在空闲' }, alice.cookie)
    assert.equal((await f.request('/entries/' + context.data.entry.id + '/plan', 'GET', undefined, alice.cookie)).status, 404)
    assert.equal(calls, 3)
  } finally { await f.close() }
})

test('关闭重启恢复执行；等待用户保持暂停；补充回答持久化', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'wish-tasks-'))
  const dbPath = join(directory, 'tasks.sqlite')
  const blocking: AgentExecutor = { async run(_input, update, signal) {
    update({ plan, stage: '正在准备' })
    await new Promise<void>((_resolve, reject) => {
      if (signal.aborted) reject(signal.reason)
      else signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
    return { status: 'ready', plan }
  } }
  let f = await fixture(blocking, dbPath)
  try {
    const alice = await f.request('/auth/register', 'POST', signup())
    const saved = await f.request('/entries', 'POST', { mode: 'input', text: '准备活动' }, alice.cookie)
    const path = '/entries/' + saved.data.entry.id + '/plan'
    await until(() => f.request(path, 'GET', undefined, alice.cookie), 'running')
    await f.close()
    let calls = 0
    const resumed: AgentExecutor = { async run(input) {
      calls++
      assert.equal(input.plan!.title, plan.title)
      return input.reply ? { status: 'ready', plan } : { status: 'waiting_user', question: { id: 'persisted-question', text: '人数？' } }
    } }
    f = await fixture(resumed, dbPath)
    const waiting = await until(() => f.request(path, 'GET', undefined, alice.cookie), 'waiting_user')
    assert.equal(calls, 1)
    await f.close()
    f = await fixture(resumed, dbPath)
    assert.equal((await f.request(path, 'GET', undefined, alice.cookie)).data.status, 'waiting_user')
    assert.equal(calls, 1)
    await f.request(path + '/reply', 'POST', { taskId: waiting.taskId, questionId: waiting.question!.id, text: '十人' }, alice.cookie)
    await until(() => f.request(path, 'GET', undefined, alice.cookie), 'ready')
    const db = new DatabaseSync(dbPath)
    try { assert.equal(db.prepare('SELECT answer FROM agent_answers').get()!.answer, '十人') } finally { db.close() }
  } finally { await f.close(); rmSync(directory, { recursive: true, force: true }) }
})

test('超时、调用上限与取消均保留已有成果', async (t) => {
  for (const scenario of ['timeout', 'limit', 'cancel']) await t.test(scenario, async () => {
    const agent: AgentExecutor = { async run(_input, update, signal) {
      update({ plan })
      if (scenario === 'limit') {
        for (let i = 0; i < 3; i++) update({ consume: 'model' })
      }
      await new Promise<void>((_resolve, reject) => {
        if (signal.aborted) reject(signal.reason)
        else signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
      throw new AgentError('unreachable')
    } }
    const f = await fixture(agent, ':memory:', scenario === 'timeout' ? 60 : 5000)
    try {
      const alice = await f.request('/auth/register', 'POST', signup())
      const saved = await f.request('/entries', 'POST', { mode: 'input', text: '准备活动' }, alice.cookie)
      const path = '/entries/' + saved.data.entry.id + '/plan'
      const read = () => f.request(path, 'GET', undefined, alice.cookie)
      if (scenario === 'cancel') {
        const active = await until(read, 'running')
        await f.request(path + '/cancel', 'POST', { taskId: active.taskId }, alice.cookie)
      }
      const result = await until(read, scenario === 'cancel' ? 'cancelled' : 'failed')
      assert.equal(result.plan!.title, plan.title)
      if (scenario !== 'cancel') assert.match(result.message, scenario === 'timeout' ? /超时/ : /上限/)
    } finally { await f.close() }
  })
})

test('v1 数据库升级保留记录，不会自动为历史愿望创建付费任务', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'wish-migration-'))
  const dbPath = join(directory, 'old.sqlite')
  let f = await fixture(undefined, dbPath)
  try {
    const alice = await f.request('/auth/register', 'POST', signup())
    const saved = await f.request('/entries', 'POST', { mode: 'input', text: '旧愿望' }, alice.cookie)
    await f.close()
    const old = new DatabaseSync(dbPath)
    old.exec('DROP TABLE agent_work_events; DROP TABLE agent_answers; DROP TABLE agent_tasks; PRAGMA user_version = 1;')
    old.close()
    let calls = 0
    f = await fixture({ async run() { calls++; return { status: 'ready', plan } } }, dbPath)
    const path = '/entries/' + saved.data.entry.id + '/plan'
    const before = await f.request(path, 'GET', undefined, alice.cookie)
    assert.equal(before.data.taskId, null)
    assert.equal(calls, 0)
    assert.equal((await f.request('/entries', 'GET', undefined, alice.cookie)).data.entries[0].text, '旧愿望')
    await f.request(path + '/run', 'POST', { taskId: null }, alice.cookie)
    await until(() => f.request(path, 'GET', undefined, alice.cookie), 'ready')
    assert.equal(calls, 1)
  } finally { await f.close(); rmSync(directory, { recursive: true, force: true }) }
})
