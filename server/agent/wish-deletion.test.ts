import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createApp } from '../app.ts'
import { wishMemory, situationSnapshot } from './situation.ts'
import type { AgentPlan, AgentPlanResponse, ViewAgentRunDetail, ViewUserRecord, ViewPage } from '../../shared/types.ts'

const plan: AgentPlan = { title: '已保存的原计划', understanding: '', completed: [], steps: ['执行第一步'], body: '完整正文', sources: [], assumptions: [], nextAction: '开始' }
async function fixture(dbPath = ':memory:') {
  const service = createApp({ dbPath, rateLimitMax: 100, agent: { async run() { return { status: 'ready', plan } } } })
  const server = service.app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No server')
  return {
    async request<T = Record<string, unknown>>(path: string, cookie?: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') {
      const response = await fetch('http://127.0.0.1:' + address.port + '/api' + path, {
        method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body),
      })
      return { status: response.status, data: (response.status === 204 ? null : await response.json()) as T, cookie: response.headers.get('set-cookie')?.split(';')[0] }
    },
    async close() { await new Promise<void>(resolve => server.close(() => resolve())); await service.close() },
  }
}
type Fixture = Awaited<ReturnType<typeof fixture>>
const signup = async (f: Fixture, username: string) => (await f.request('/auth/register', undefined, { username, password: 'test-password' })).cookie!
const save = async (f: Fixture, cookie: string, text: string, mode = 'input') => (await f.request<{ entry: { id: number } }>('/entries', cookie, { mode, text })).data.entry.id
async function ready(f: Fixture, cookie: string, entryId: number) {
  for (let i = 0; i < 100; i++) {
    const result = (await f.request<AgentPlanResponse>('/entries/' + entryId + '/plan', cookie)).data
    if (result.status === 'ready') return result
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('Plan not ready')
}

test('普通输入愿望可删除，输出不可删除；列表、推荐、检索同步移除，原计划与重启历史保留', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'wish-delete-'))
  const dbPath = join(directory, 'test.sqlite')
  let f = await fixture(dbPath)
  try {
    const a = await signup(f, 'Alice'), b = await signup(f, 'Bob')
    const id = await save(f, a, '我想买一个通勤包'), other = await save(f, a, '另一条愿望'), output = await save(f, a, '我现在有一个小时空闲', 'output')
    const saved = await ready(f, a, id)
    const detailPath = '/view/agent-runs/' + saved.taskId
    const before = (await f.request<ViewAgentRunDetail>(detailPath, a)).data
    const records = (await f.request<ViewPage<ViewUserRecord>>('/view/user-records', a)).data.items
    assert.deepEqual(records.find(item => item.entryId === id)!.sourceWish, { entryId: id, title: '我想买一个通勤包', deleted: false })
    assert.equal(records.find(item => item.entryId === output)!.sourceWish, undefined)
    assert.equal((await f.request('/entries/' + id, undefined, {}, 'DELETE')).status, 401)
    assert.equal((await f.request('/entries/' + id, b, {}, 'DELETE')).status, 404)
    assert.equal((await f.request('/entries/' + output, a, {}, 'DELETE')).status, 404)
    assert.equal((await f.request('/entries/invalid', a, {}, 'DELETE')).status, 400)
    const deletePath = '/entries/' + id + '/delete'
    assert.equal((await f.request(deletePath, undefined, {})).status, 401)
    assert.equal((await f.request(deletePath, b, {})).status, 404)
    assert.equal((await f.request('/entries/' + output + '/delete', a, {})).status, 404)
    assert.equal((await f.request('/entries/invalid/delete', a, {})).status, 400)
    assert.equal((await f.request(deletePath, a, {})).status, 200)
    const entries = (await f.request<{ entries: { id: number }[] }>('/entries', a)).data.entries
    assert.deepEqual(entries.map(entry => entry.id).sort((a, b) => a - b), [other, output])
    assert.ok(!(await f.request<ViewPage<ViewUserRecord>>('/view/user-records', a)).data.items.some(item => item.kind === 'input' && item.entryId === id))
    assert.ok(!(await f.request<{ recommendations: { entryId: number }[] }>('/recommendations', a)).data.recommendations.some(item => item.entryId === id))
    const after = (await f.request<ViewAgentRunDetail>(detailPath, a)).data
    assert.deepEqual(after.plan, before.plan); assert.deepEqual(after.events, before.events)
    assert.equal(after.sourceWish!.deleted, true)
    assert.equal((await f.request<AgentPlanResponse>('/entries/' + id + '/plan', a)).data.status, 'ready')
    assert.equal((await f.request('/entries/' + id + '/plan/run', a, { taskId: saved.taskId })).status, 410)
    assert.equal((await f.request('/ideas/import', a, { entryId: id })).status, 404)
    await f.close(); f = await fixture(dbPath)
    assert.deepEqual((await f.request<ViewAgentRunDetail>(detailPath, a)).data, after)
    assert.equal((await f.request('/entries/' + id, a, {}, 'DELETE')).status, 200)
    const db = new DatabaseSync(dbPath, { readOnly: true })
    try {
      assert.equal(wishMemory(db, 1).search('通勤包').wishes.length, 0)
      assert.throws(() => wishMemory(db, 1).read(id))
      assert.ok(situationSnapshot(db, 1).wishes.every(item => item.entryId !== id))
      assert.equal(db.prepare('PRAGMA user_version').get()!.user_version, 13)
    } finally { db.close() }
  } finally {
    await f.close(); assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep)); rmSync(directory, { recursive: true, force: true })
  }
})

test('输入愿望与其灵感同步删除，组合计划及其他灵感保留；从灵感入口删除也移除原愿望', async () => {
  const f = await fixture()
  try {
    const a = await signup(f, 'Alice')
    const first = await save(f, a, '制作阅读助手'), second = await save(f, a, '保留的复习工具')
    const importIdea = async (entryId: number) => (await f.request<{ idea: { id: string } }>('/ideas/import', a, { entryId })).data.idea.id
    const firstIdea = await importIdea(first), secondIdea = await importIdea(second)
    const collection = (await f.request<{ entryId: number }>('/ideas/plan', a, { ids: [firstIdea, secondIdea], goal: '做一个工具', requestId: randomUUID() })).data.entryId
    const saved = await ready(f, a, collection)
    assert.equal(saved.sourceWish, null)
    assert.equal((await f.request('/entries/' + collection, a, {}, 'DELETE')).status, 404)
    const removed = await f.request<{ ideaIds: string[] }>('/entries/' + first, a, {}, 'DELETE')
    assert.deepEqual(removed.data.ideaIds, [firstIdea])
    const updated = (await f.request<AgentPlanResponse>('/entries/' + collection + '/plan', a)).data
    assert.deepEqual(updated.plan, saved.plan)
    assert.deepEqual(updated.sourceIdeas!.map(idea => [idea.id, idea.deleted]), [[firstIdea, true], [secondIdea, false]])
    assert.equal((await f.request('/ideas/' + secondIdea, a, {}, 'DELETE')).status, 204)
    assert.ok(!(await f.request<ViewPage<ViewUserRecord>>('/view/user-records', a)).data.items.some(item => item.entryId === second && item.kind === 'input'))
    assert.equal((await f.request<AgentPlanResponse>('/entries/' + collection + '/plan', a)).data.status, 'ready')
  } finally { await f.close() }
})
