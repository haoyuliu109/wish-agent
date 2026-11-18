import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { emptyProfile, type AgentPlan } from '../../shared/types.ts'
import type { AgentConfig, AgentInput, AgentUpdate } from './contracts.ts'
import { createDeepExecutor } from './runtime.ts'
import { createApp } from '../app.ts'
import type { AgentPlanResponse, Entry, ViewAgentRunDetail } from '../../shared/types.ts'

const original: AgentPlan = { title: '原计划', understanding: '完整准备成果', completed: ['已准备'], steps: ['开始行动'],
  body: '完整正文'.repeat(500) + '末尾完成标准', sources: [], assumptions: ['待确认'], nextAction: '查看现场情况' }
const overview = { ...original, body: '点击项目查看原计划。', relatedEntries: [1, 2, 3, 4].map(entryId => ({ entryId, reason: '适合当前情境' })),
  overview: [{ type: 'text', text: '这次去超市，可以买 ' }, ...[1, 2, 3, 4, 1].flatMap((entryId, index) => [
    { type: 'plan', label: '商品' + (index + 1), entryId }, { type: 'text', text: index === 4 ? '。' : '、' },
  ])] }

async function execute(output: unknown, options: { read?: number[]; missing?: boolean; newer?: boolean } = {}) {
  let turn = 0
  let reads = 0
  const events: AgentUpdate[] = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const request = JSON.parse(body)
    const selected = ++turn === 1 ? [{ name: 'search_wishes', args: { query: '' } }]
      : turn === 2 && options.read?.length ? options.read.map(entryId => ({ name: 'read_saved_plan', args: { entryId } }))
      : [{ name: 'finish_preparation', args: output }]
    assert.ok(request.tools.some((item: { function: { name: string } }) => item.function.name === selected[0]!.name))
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ id: 'overview-' + turn, object: 'chat.completion', created: 1, model: 'test-model', choices: [{ index: 0,
      message: { role: 'assistant', content: null, tool_calls: selected.map((item, index) => ({ id: `call-${turn}-${index}`, type: 'function',
        function: { name: item.name, arguments: JSON.stringify(item.args) } })) }, finish_reason: 'tool_calls' }] }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing address')
  const config: AgentConfig = { baseURL: `http://127.0.0.1:${address.port}/v1`, model: 'test-model', apiKey: 'test', tavilyKey: 'test',
    timeoutMs: 180000, maxModelCalls: 12, maxWebCalls: 0, concurrency: 1 }
  const executor = createDeepExecutor(config, ':memory:', { fetch: async () => { throw new Error('不得联网') } })
  const input: AgentInput = { taskId: 'overview', wish: '现在去超市', profile: emptyProfile(), reply: null, plan: null, sources: [],
    usage: { model: 0, web: 0 }, situation: { totalWishes: 4, wishes: [] }, wishMemory: {
      search: () => ({ wishes: [1, 2, 3, 4].map(entryId => ({ entryId, text: '愿望' + entryId, status: 'ready' })), nextCursor: null }),
      read(entryId) {
        if (![1, 2, 3, 4].includes(entryId)) throw new Error('not owned')
        reads++
        return { entryId, text: '愿望' + entryId, status: 'ready', plan: options.missing ? null : original,
          savedTaskId: options.newer && reads > 4 ? 'newer-run' : 'saved-' + entryId }
      },
    } }
  try {
    const result = await executor.run(input, event => events.push(event), AbortSignal.timeout(10000))
    return { result, reads, events }
  } finally { await executor.close!(); await new Promise<void>(resolve => server.close(() => resolve())) }
}

test('概述支持超过三项、多项同计划，任务编号由服务端绑定读取时成果，不重新查询或联网', async () => {
  const { result, reads, events } = await execute(overview, { read: [1, 2, 3, 4], newer: true })
  assert.equal(result.status, 'ready')
  if (result.status !== 'ready') throw new Error('Missing overview')
  const links = result.plan.overview!.filter(part => part.type === 'plan')
  assert.deepEqual(links.map(part => part.taskId), ['saved-1', 'saved-2', 'saved-3', 'saved-4', 'saved-1'])
  assert.equal(reads, 4)
  assert.ok(!events.some(event => event.consume === 'web'))
})

test('概述拒绝未读取、无已存正文、未关联和其他账号的计划；不信任模型提供的任务编号', async t => {
  for (const kind of ['unread', 'missing', 'unrelated', 'other-user'] as const) await t.test(kind, async () => {
    const entryId = kind === 'other-user' ? 999 : 1
    const output = { ...overview, relatedEntries: kind === 'unrelated' ? [] : [{ entryId, reason: '匹配' }],
      overview: [{ type: 'plan', label: '商品', entryId }] }
    await assert.rejects(execute(output, { read: kind === 'unread' ? [] : [entryId], missing: kind === 'missing' }), /未读取、未保存|不存在的愿望/)
  })
  const { result } = await execute({ ...overview, overview: [{ type: 'plan', label: '商品', entryId: 1, taskId: 'foreign-task' }] }, { read: [1, 2, 3, 4] })
  assert.equal(result.status === 'ready' && result.plan.overview?.[0]?.type === 'plan' && result.plan.overview[0].taskId, 'saved-1')
})

test('无匹配交付普通概述，不产生空链接', async () => {
  const { result } = await execute({ ...overview, relatedEntries: [], overview: [{ type: 'text', text: '暂无匹配' }] })
  assert.equal(result.status, 'ready')
  assert.ok(result.status === 'ready' && result.plan.overview?.every(part => part.type === 'text'))
})

test('真实接口固定原任务，重跑后仍读取原完整计划；跨账号拒绝，点击读取不产生新执行', async () => {
  let calls = 0
  let inputRuns = 0
  const service = createApp({ dbPath: ':memory:', rateLimitMax: 100, agent: { async run(input) {
    calls++
    if (!input.situation) return { status: 'ready', plan: { ...original, title: '原计划版本' + ++inputRuns } }
    const wish = input.wishMemory!.read(1)
    return { status: 'ready', plan: { ...original, relatedEntries: [{ entryId: 1, reason: '情境匹配' }],
      overview: [{ type: 'plan', label: '商品', entryId: 1, taskId: wish.savedTaskId }] } }
  } } })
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
    return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0], data: await response.json() as T }
  }
  async function ready(entryId: number, cookie?: string, previous?: string | null) {
    for (let i = 0; i < 100; i++) {
      const { data } = await request<AgentPlanResponse>(`/entries/${entryId}/plan`, cookie)
      if (data.status === 'ready' && data.taskId !== previous) return data
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    throw new Error('Task not ready')
  }
  try {
    const alice = await request('/auth/register', undefined, { username: 'overview-alice', password: 'test password' })
    const bob = await request('/auth/register', undefined, { username: 'overview-bob', password: 'test password' })
    const wish = await request<{ entry: Entry }>('/entries', alice.cookie, { mode: 'input', text: '采购商品' })
    const saved = await ready(wish.data.entry.id, alice.cookie)
    const situation = await request<{ entry: Entry }>('/entries', alice.cookie, { mode: 'output', text: '去超市' })
    const output = await ready(situation.data.entry.id, alice.cookie)
    const link = output.plan!.overview![0]!
    assert.ok(link.type === 'plan')
    assert.equal(link.taskId, saved.taskId)
    await request(`/entries/${wish.data.entry.id}/plan/run`, alice.cookie, { taskId: saved.taskId })
    const newer = await ready(wish.data.entry.id, alice.cookie, saved.taskId)
    assert.notEqual(newer.taskId, link.taskId)
    const count = calls
    const path = '/view/agent-runs/' + link.taskId
    for (let i = 0; i < 2; i++) {
      const response = await request<ViewAgentRunDetail>(path, alice.cookie)
      assert.equal(response.status, 200)
      assert.equal(response.data.plan!.title, '原计划版本1')
      assert.equal(response.data.plan!.body, original.body)
    }
    assert.equal((await request(path, bob.cookie)).status, 404)
    assert.equal((await request(path)).status, 401)
    assert.equal(calls, count)
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); await service.close() }
})
