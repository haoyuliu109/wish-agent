import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from '../app.ts'
import type { AgentPlan, ViewPage, ViewUserRecord, WishBatch } from '../../shared/types.ts'

const plan: AgentPlan = { title: '准备完成', understanding: '明确的准备', completed: ['整理材料'], steps: ['开始行动'], body: '可使用的计划正文', sources: [], assumptions: ['条件未知时使用初步方案'], nextAction: '开始第一步' }
const pause = (ms = 10) => new Promise(resolve => setTimeout(resolve, ms))
async function fixture(options: Omit<Parameters<typeof createApp>[0], 'dbPath'> = {}) {
  const service = createApp({ ...options, dbPath: ':memory:', rateLimitMax: 100 })
  const server = service.app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing address')
  const baseURL = 'http://127.0.0.1:' + address.port + '/api'
  async function request<T = { batch: WishBatch }>(path: string, cookie?: string, body?: unknown) {
    const res = await fetch(baseURL + path, {
      method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, data: await res.json() as T, cookie: res.headers.get('set-cookie')?.split(';')[0] }
  }
  return { request, register: async (username = 'Alice') => (await request('/auth/register', undefined, { username, password: 'test-password' })).cookie!,
    close: async () => { await new Promise<void>(resolve => server.close(() => resolve())); await service.close() } }
}
async function until(read: () => Promise<{ data: { batch: WishBatch } }>, check: (batch: WishBatch) => boolean) {
  for (let i = 0; i < 200; i++) {
    const { data } = await read()
    if (check(data.batch)) return data.batch
    await pause()
  }
  throw new Error('Batch did not reach expected progress')
}

test('四步按真实结果汇总，全部子计划完成后解锁；画像只处理一次，无新增信息也完成', async () => {
  let releaseSplit!: (wishes: string[]) => void
  let releaseProfile!: (result: unknown) => void
  const plans = new Map<string, () => void>()
  let extractions = 0
  let recognitions = 0
  const f = await fixture({
    recognizer: { async recognize() { return ++recognitions === 1 ? await new Promise<string[]>(resolve => { releaseSplit = resolve }) : ['下一批'] } },
    memoryExtractor: async () => { extractions++; return extractions === 1 ? await new Promise(resolve => { releaseProfile = resolve }) : { updates: [] } },
    agentLimits: { concurrency: 2 }, agent: { async run(input) {
      if (input.wish !== '下一批') await new Promise<void>(resolve => plans.set(input.wish, resolve))
      assert.equal(input.reply, null)
      return { status: 'ready', plan }
    } },
  })
  try {
    const alice = await f.register(), bob = await f.register('Bobby')
    const body = { text: '两个愿望', requestId: 'four-step-first' }
    const created = await f.request('/wish-batches', alice, body)
    assert.equal(created.status, 202)
    assert.deepEqual(created.data.batch.steps, { save: 'done', split: 'pending', plan: 'pending', profile: 'pending' })
    const path = '/wish-batches/' + created.data.batch.id
    const read = () => f.request(path, alice)
    assert.equal((await f.request('/wish-batches', alice, body)).data.batch.id, created.data.batch.id)
    assert.equal((await f.request('/wish-batches', alice, { ...body, requestId: 'four-step-second' })).status, 409)
    assert.equal((await f.request(path, bob)).status, 404)
    for (let i = 0; !releaseSplit && i < 100; i++) await pause()
    releaseSplit(['一', '二'])
    const split = await until(read, batch => batch.steps.profile === 'running')
    assert.equal(split.steps.split, 'done')
    assert.equal(split.steps.plan, 'pending')
    assert.equal(plans.size, 0)
    releaseProfile({ updates: [] })
    await until(read, batch => batch.steps.plan === 'running')
    for (let i = 0; plans.size < 2 && i < 100; i++) await pause()
    assert.equal(plans.size, 2)
    plans.get('一')!()
    const incomplete = (await read()).data.batch
    assert.equal(incomplete.processing, true)
    assert.notEqual(incomplete.steps.plan, 'done')
    assert.equal((await f.request('/wish-batches', alice, { ...body, requestId: 'four-step-third' })).status, 409)
    plans.get('二')!()
    const done = await until(read, batch => !batch.processing)
    assert.deepEqual(done.steps, { save: 'done', split: 'done', plan: 'done', profile: 'done' })
    assert.equal(extractions, 1)
    const records = (await f.request<ViewPage<ViewUserRecord>>('/view/user-records', alice)).data.items
    assert.ok(records.some(item => item.batch?.id === done.id && item.text === body.text))
    assert.equal((await f.request('/wish-batches', alice, { text: '下一个愿望', requestId: 'four-step-next' })).status, 202)
  } finally { for (const finish of plans.values()) finish(); releaseProfile?.({ updates: [] }); releaseSplit?.(['一']); await f.close() }
})

test('拆分失败跳过后续；画像失败保留计划；无响应执行器超时后解锁', async t => {
  for (const scenario of ['split', 'profile', 'plan-timeout', 'not-connected']) await t.test(scenario, async () => {
    let extractions = 0
    const f = await fixture({
      recognizer: scenario === 'not-connected' ? undefined : { async recognize() { if (scenario === 'split') throw new Error('offline'); return scenario === 'profile' ? ['第一个愿望', '第二个愿望'] : ['一个愿望'] } },
      memoryExtractor: async () => { extractions++; if (scenario === 'profile') throw new Error('offline'); return { updates: [] } },
      agentLimits: { timeoutMs: 50 }, agent: { async run(_input, update) {
        update({ plan })
        if (scenario === 'plan-timeout') return await new Promise(() => {})
        return { status: 'ready', plan }
      } },
    })
    try {
      const cookie = await f.register()
      const created = await f.request('/wish-batches', cookie, { text: '愿望原文', requestId: 'failure-original' })
      const done = await until(() => f.request('/wish-batches/' + created.data.batch.id, cookie), batch => !batch.processing)
      assert.equal(done.steps.save, 'done')
      if (scenario === 'split' || scenario === 'not-connected') assert.deepEqual(done.steps, { save: 'done', split: 'failed', plan: 'skipped', profile: 'skipped' })
      if (scenario === 'profile') {
        assert.equal(extractions, 1)
        assert.deepEqual(done.steps, { save: 'done', split: 'done', plan: 'done', profile: 'failed' })
        const records = (await f.request<ViewPage<ViewUserRecord>>('/view/user-records', cookie)).data.items
        assert.ok(records.find(item => item.batch?.id === done.id)?.batch?.memoryError)
      }
      if (scenario === 'plan-timeout') {
        assert.equal(done.steps.plan, 'failed')
        const result = await f.request<{ plan: AgentPlan }>('/entries/' + done.entries[0]!.id + '/plan', cookie)
        assert.equal(result.data.plan.body, plan.body)
      }
      assert.equal((await f.request('/wish-batches', cookie, { text: '新的愿望', requestId: 'failure-next' })).status, 202)
    } finally { await f.close() }
  })
})

test('只重试失败画像，账号隔离、重复点击幂等，愿望和已存计划保持原任务', async () => {
  let extractions = 0
  let recognitions = 0
  let plans = 0
  let release!: (result: unknown) => void
  const f = await fixture({
    recognizer: { async recognize() { recognitions++; return ['学习 Python'] } },
    memoryExtractor: async () => {
      if (++extractions === 1) throw new Error('private-api-key offline')
      return new Promise(resolve => { release = resolve })
    },
    agent: { async run() { plans++; return { status: 'ready', plan } } },
  })
  try {
    const alice = await f.register(), bob = await f.register('Bobby')
    const created = await f.request('/wish-batches', alice, { text: '我熟悉 Python。想学习 Python', requestId: 'profile-retry-test' })
    const path = '/wish-batches/' + created.data.batch.id
    const failed = await until(() => f.request(path, alice), batch => !batch.processing)
    assert.equal(failed.steps.profile, 'failed')
    assert.match(failed.memoryError, /画像模型请求失败/)
    assert.ok(!failed.memoryError.includes('private-api-key'))
    const entryId = failed.entries[0]!.id
    const original = (await f.request<{ taskId: string; plan: AgentPlan }>('/entries/' + entryId + '/plan', alice)).data
    assert.equal((await f.request(path + '/retry', bob, {})).status, 404)
    const retry = await f.request(path + '/retry', alice, {})
    assert.equal(retry.data.batch.steps.profile, 'pending')
    assert.equal(retry.data.batch.memoryError, '')
    await until(() => f.request(path, alice), batch => batch.steps.profile === 'running')
    await f.request(path + '/retry', alice, {})
    assert.equal(extractions, 2)
    release({ updates: [{ field: 'skills', value: '熟悉 Python', sourceQuotes: ['我熟悉 Python'] }] })
    const ready = await until(() => f.request(path, alice), batch => !batch.processing)
    assert.equal(ready.steps.profile, 'done')
    assert.equal(ready.memoryError, '')
    assert.deepEqual(ready.entries, failed.entries)
    assert.equal(recognitions, 1); assert.equal(plans, 1)
    const unchanged = (await f.request<{ taskId: string; plan: AgentPlan }>('/entries/' + entryId + '/plan', alice)).data
    assert.deepEqual(unchanged, original)
    await f.request(path + '/retry', alice, {})
    assert.equal(extractions, 2)
  } finally { release?.({ updates: [] }); await f.close() }
})
