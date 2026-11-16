import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createApp } from '../app.ts'
import { AgentError, type AgentExecutor } from './contracts.ts'
import type { AgentPlan, AgentPlanResponse, Entry, User, ViewAgentRun, ViewAgentRunDetail, ViewPage, ViewUserRecord } from '../../shared/types.ts'

async function fixture(dbPath = ':memory:', agent?: AgentExecutor) {
  const service = createApp({ dbPath, agent, rateLimitMax: 100, now: () => 1800000000000 })
  const server = service.app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No address')
  return {
    async request<T>(path: string, cookie?: string, body?: unknown) {
      const res = await fetch('http://127.0.0.1:' + address.port + '/api' + path, {
        method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      return { status: res.status, data: (res.status === 204 ? null : await res.json()) as T, cookie: res.headers.get('set-cookie')?.split(';')[0] }
    },
    async close() { await new Promise<void>(resolve => server.close(() => resolve())); await service.close() },
  }
}
const signup = (username: string) => ({ username, password: 'correct password' })
const plan: AgentPlan = { title: '活动方案', understanding: '筹备读书会', completed: ['准备文案'], steps: ['选择时间'], body: '邀请文案正文', sources: [], assumptions: [], nextAction: '确定日期' }
async function until(f: Awaited<ReturnType<typeof fixture>>, path: string, cookie: string | undefined, status: AgentPlanResponse['status']) {
  for (let i = 0; i < 100; i++) {
    const result = await f.request<AgentPlanResponse>(path, cookie)
    if (result.data.status === status) return result.data
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('Task did not reach ' + status)
}

test('View 按账号隔离、同时间戳分页、未登录/失效会话及参数校验', async () => {
  const f = await fixture()
  try {
    const alice = await f.request<{ user: User }>('/auth/register', undefined, signup('Alice'))
    const bob = await f.request<{ user: User }>('/auth/register', undefined, signup('Bob'))
    for (let i = 0; i < 23; i++) await f.request('/entries', alice.cookie, { mode: 'input', text: '愿望' + i })
    await f.request('/entries', alice.cookie, { mode: 'output', text: '有一个小时' })
    for (const path of ['/view/user-records', '/view/agent-runs']) {
      assert.equal((await f.request(path)).status, 401)
      assert.deepEqual((await f.request<ViewPage<unknown>>(path, bob.cookie)).data.items, [])
      assert.equal((await f.request(path + '?cursor=invalid', alice.cookie)).status, 400)
    }
    const first = (await f.request<ViewPage<ViewUserRecord>>('/view/user-records', alice.cookie)).data
    assert.equal(first.items.length, 20)
    const second = (await f.request<ViewPage<ViewUserRecord>>('/view/user-records?cursor=' + first.nextCursor, alice.cookie)).data
    assert.equal(second.items.length, 4)
    assert.equal(second.nextCursor, null)
    assert.equal(new Set([...first.items, ...second.items].map(item => item.id)).size, 24)
    assert.ok([...first.items, ...second.items].some(item => item.kind === 'output' && item.taskId === null))
    const runs = (await f.request<ViewPage<ViewAgentRun>>('/view/agent-runs', alice.cookie)).data
    const more = (await f.request<ViewPage<ViewAgentRun>>('/view/agent-runs?cursor=' + runs.nextCursor, alice.cookie)).data
    assert.equal(runs.items.length, 20)
    assert.equal(more.items.length, 3)
    assert.equal(new Set([...runs.items, ...more.items].map(item => item.taskId)).size, 23)
    const path = '/view/agent-runs/' + runs.items[0]!.taskId
    assert.equal((await f.request(path)).status, 401)
    assert.equal((await f.request(path, bob.cookie)).status, 404)
    assert.equal((await f.request('/view/agent-runs/missing', alice.cookie)).status, 404)
    await f.request('/auth/logout', alice.cookie, {})
    assert.equal((await f.request(path, alice.cookie)).status, 401)
  } finally { await f.close() }
})

test('View 记录真实阶段、来源与成果；追问同任务，重跑新任务；只读不重复；重启保留', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'wish-view-'))
  const dbPath = join(directory, 'test.sqlite')
  const agent: AgentExecutor = { async run(input, update) {
    update({ stage: '调研中', note: '已整理需求', source: { title: '资料', url: 'https://example.org/guide' }, plan })
    update({ stage: '调研中', note: '已整理需求', source: { title: '资料', url: 'https://example.org/guide' }, plan })
    if (input.wish === '失败任务') throw new AgentError('搜索服务不可用。')
    return input.reply ? { status: 'ready', plan } : { status: 'waiting_user', question: { id: 'q1', text: '几个人？' } }
  } }
  let f = await fixture(dbPath, agent)
  try {
    const alice = await f.request('/auth/register', undefined, signup('Alice'))
    const entry = await f.request<{ entry: Entry }>('/entries', alice.cookie, { mode: 'input', text: '办读书会' })
    const path = '/entries/' + entry.data.entry.id + '/plan'
    const waiting = await until(f, path, alice.cookie, 'waiting_user')
    const detailPath = '/view/agent-runs/' + waiting.taskId
    const before = (await f.request<ViewAgentRunDetail>(detailPath, alice.cookie)).data
    assert.equal(before.legacy, false)
    assert.equal(before.events.filter(event => event.kind === 'progress').length, 1)
    assert.equal(before.events.filter(event => event.kind === 'source').length, 1)
    assert.equal(before.events.filter(event => event.kind === 'plan').length, 1)
    assert.ok(before.events.some(event => event.kind === 'question'))
    await f.request('/view/user-records', alice.cookie); await f.request('/view/agent-runs', alice.cookie)
    assert.deepEqual((await f.request<ViewAgentRunDetail>(detailPath, alice.cookie)).data, before)
    const reply = { taskId: waiting.taskId, questionId: 'q1', text: '十个人' }
    await f.request(path + '/reply', alice.cookie, reply)
    assert.equal((await f.request(path + '/reply', alice.cookie, reply)).status, 409)
    const ready = await until(f, path, alice.cookie, 'ready')
    assert.equal(ready.taskId, waiting.taskId)
    const final = (await f.request<ViewAgentRunDetail>(detailPath, alice.cookie)).data
    assert.equal(final.plan!.body, plan.body)
    assert.equal(final.answers.length, 1)
    assert.equal(final.events.filter(event => event.kind === 'answer').length, 1)
    const users = (await f.request<ViewPage<ViewUserRecord>>('/view/user-records', alice.cookie)).data.items
    assert.ok(users.some(item => item.kind === 'answer' && item.text === '十个人' && item.taskId === ready.taskId))
    await f.request(path + '/run', alice.cookie, { taskId: ready.taskId })
    const rerun = await until(f, path, alice.cookie, 'waiting_user')
    assert.notEqual(rerun.taskId, ready.taskId)
    const updatedUsers = (await f.request<ViewPage<ViewUserRecord>>('/view/user-records', alice.cookie)).data.items
    assert.equal(updatedUsers.find(item => item.kind === 'input')!.taskId, rerun.taskId)
    await f.request(path + '/cancel', alice.cookie, { taskId: rerun.taskId })
    const cancelledPath = '/view/agent-runs/' + rerun.taskId
    const cancelled = (await f.request<ViewAgentRunDetail>(cancelledPath, alice.cookie)).data
    assert.equal(cancelled.events.at(-1)!.data.status, 'cancelled')
    assert.deepEqual((await f.request<ViewAgentRunDetail>(detailPath, alice.cookie)).data, final)
    const failedEntry = await f.request<{ entry: Entry }>('/entries', alice.cookie, { mode: 'input', text: '失败任务' })
    const failed = await until(f, '/entries/' + failedEntry.data.entry.id + '/plan', alice.cookie, 'failed')
    const failure = (await f.request<ViewAgentRunDetail>('/view/agent-runs/' + failed.taskId, alice.cookie)).data
    assert.equal(failure.events.at(-1)!.data.message, '搜索服务不可用。')
    assert.ok(failure.plan)
    await f.close()
    f = await fixture(dbPath)
    assert.deepEqual((await f.request<ViewAgentRunDetail>(detailPath, alice.cookie)).data, final)
    assert.deepEqual((await f.request<ViewAgentRunDetail>(cancelledPath, alice.cookie)).data, cancelled)
    // Simulate a real v2 database: no audit table, existing tasks/answers remain.
    await f.close()
    const db = new DatabaseSync(dbPath)
    db.exec('DROP TABLE agent_work_events; PRAGMA user_version = 2;')
    db.close()
    f = await fixture(dbPath)
    const legacy = (await f.request<ViewAgentRunDetail>(detailPath, alice.cookie)).data
    assert.equal(legacy.legacy, true)
    assert.deepEqual(legacy.plan, final.plan)
    assert.deepEqual(legacy.answers, final.answers)
    assert.deepEqual(legacy.events, [])
    assert.equal((await f.request<ViewPage<ViewAgentRun>>('/view/agent-runs', alice.cookie)).data.items.length, 3)
    // Early v2 installations did not yet have agent_answers.
    await f.close()
    const early = new DatabaseSync(dbPath)
    early.exec('DROP TABLE agent_work_events; DROP TABLE agent_answers; PRAGMA user_version = 2;')
    early.close()
    f = await fixture(dbPath)
    assert.deepEqual((await f.request<ViewAgentRunDetail>(detailPath, alice.cookie)).data.answers, [])
    assert.equal((await f.request('/view/user-records', alice.cookie)).status, 200)
    // A deployed v3 database can have the event table but be missing agent_answers.
    await f.close()
    const incomplete = new DatabaseSync(dbPath)
    incomplete.exec('DROP TABLE agent_answers; PRAGMA user_version = 3;')
    const existingEvents = incomplete.prepare('SELECT count(*) AS count FROM agent_work_events').get()!.count
    incomplete.close()
    f = await fixture(dbPath)
    const recovered = await f.request<ViewPage<ViewUserRecord>>('/view/user-records', alice.cookie)
    assert.equal(recovered.status, 200)
    assert.ok(recovered.data.items.some(item => item.text === '办读书会'))
    assert.deepEqual((await f.request<ViewAgentRunDetail>(detailPath, alice.cookie)).data.plan, final.plan)
    await f.close()
    f = await fixture(dbPath)
    assert.equal((await f.request('/view/user-records', alice.cookie)).status, 200)
    const upgraded = new DatabaseSync(dbPath, { readOnly: true })
    try {
      assert.equal(upgraded.prepare('PRAGMA user_version').get()!.user_version, 4)
      assert.equal(upgraded.prepare('SELECT count(*) AS count FROM agent_work_events').get()!.count, existingEvents)
    } finally { upgraded.close() }
  } finally { await f.close(); rmSync(directory, { recursive: true, force: true }) }
})
