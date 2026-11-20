import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { createServer } from 'node:http'
import { createApp } from '../app.ts'
import { createIdeaAnalyzer, type IdeaAnalyzer } from '../ideas.ts'
import type { Idea, IdeaGraph } from '../../shared/ideas.ts'
import type { AgentExecutor, AgentInput } from './contracts.ts'
import type { AgentPlanResponse, ViewAgentRunDetail } from '../../shared/types.ts'
type TestData = { idea: Idea; ideas: Idea[]; entry: { id: number }; entryId: number }

async function fixture(options: Partial<Parameters<typeof createApp>[0]> = {}) {
  const service = createApp({ dbPath: ':memory:', rateLimitMax: 100, ...options })
  const server = service.app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No address')
  return {
    async request<T = TestData>(path: string, cookie?: string, body?: unknown, method?: string) {
      const response = await fetch('http://127.0.0.1:' + address.port + '/api' + path, {
        method: method ?? (body === undefined ? 'GET' : 'POST'), headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      return { status: response.status, data: (response.status === 204 ? null : await response.json()) as T, cookie: response.headers.get('set-cookie')?.split(';')[0] }
    },
    async close() { await new Promise<void>(r => server.close(() => r())); await service.close() },
  }
}
type Fixture = Awaited<ReturnType<typeof fixture>>
const signup = async (f: Fixture, name = 'Alice') => (await f.request('/auth/register', undefined, { username: name, password: 'correct password' })).cookie!
const idea = (title: string) => ({ title, content: title + '：希望把阅读素材整理成问题，帮助理解。', tags: ['阅读'] })
const create = async (f: Fixture, cookie: string, title: string) => {
  const result = await f.request('/ideas', cookie, idea(title))
  assert.equal(result.status, 201)
  return result.data.idea as Idea
}
async function until(f: Fixture, cookie: string, ready: (g: IdeaGraph) => boolean) {
  for (let i = 0; i < 150; i++) {
    const result = await f.request<IdeaGraph>('/ideas', cookie)
    if (ready(result.data)) return result.data as IdeaGraph
    await new Promise(r => setTimeout(r, 10))
  }
  throw new Error('Graph did not settle')
}
const settle = (f: Fixture, cookie: string) => until(f, cookie, g => g.ideas.every(i => !['queued', 'running'].includes(i.analysis)))
const analyzer: IdeaAnalyzer = async ({ idea, candidates }) => ({ summary: idea.title + '的简短摘要', tags: ['工具'], relations: candidates.slice(0, 1).map(target => ({ target: target.id, type: 'combines', reason: '可以复用相同的阅读素材。' })) })

test('灵感接口要求登录、严格校验、账号隔离、愿望导入幂等，未配置模型仍可保存', async () => {
  const f = await fixture()
  try {
    assert.equal((await f.request('/ideas')).status, 401)
    const a = await signup(f), b = await signup(f, 'Bob')
    const first = await create(f, a, '自动提问')
    assert.equal(first.analysis, 'not_configured')
    assert.equal((await f.request('/ideas', b)).data.ideas.length, 0)
    assert.equal((await f.request('/ideas/' + first.id + '/analyze', b, {})).status, 404)
    assert.equal((await f.request('/ideas/' + first.id, b, {}, 'DELETE')).status, 404)
    assert.equal((await f.request('/ideas/' + first.id + '/delete', undefined, {})).status, 401)
    assert.equal((await f.request('/ideas/' + first.id + '/delete', b, {})).status, 404)
    assert.equal((await f.request('/ideas', a, { ...idea(''), title: ' ' })).status, 400)
    assert.equal((await f.request('/ideas', a, { ...idea('a'), content: 'a'.repeat(2001) })).status, 400)
    assert.equal((await f.request('/ideas', a, { ...idea('a'), userId: 2 })).status, 400)
    const entry = await f.request('/entries', a, { mode: 'input', text: '我想制作阅读助手' })
    assert.equal((await f.request('/ideas/import', b, { entryId: entry.data.entry.id })).status, 404)
    const imported = await f.request('/ideas/import', a, { entryId: entry.data.entry.id })
    assert.equal(imported.status, 201)
    assert.equal((await f.request('/ideas/import', a, { entryId: entry.data.entry.id })).data.idea.id, imported.data.idea.id)
    assert.equal((await f.request('/ideas', a)).data.ideas.length, 2)
    assert.equal((await f.request('/ideas/' + first.id + '/analyze', a, {})).status, 503)
  } finally { await f.close() }
})

test('自动关联只引用本人候选；确认、忽略和重新分析不重复或恢复被拒绝关系', async () => {
  const seen: string[][] = []
  const f = await fixture({ ideaAnalyzer: async (input, signal) => { seen.push(input.candidates.map(c => c.title)); return analyzer(input, signal) } })
  try {
    const a = await signup(f), b = await signup(f, 'Bob')
    await create(f, b, '其他账号的私密想法')
    const first = await create(f, a, '自动提问'), second = await create(f, a, '间隔复习')
    let graph = await settle(f, a)
    assert.equal(graph.edges.length, 1)
    assert.ok(!seen.flat().includes('其他账号的私密想法'))
    const edge = graph.edges[0]
    assert.equal(edge.status, 'suggested')
    assert.equal((await f.request('/idea-edges/' + edge.id, b, { status: 'confirmed' }, 'PATCH')).status, 404)
    assert.equal((await f.request('/idea-edges/' + edge.id, a, { status: 'wrong' }, 'PATCH')).status, 400)
    assert.equal((await f.request('/idea-edges/' + edge.id, a, { status: 'confirmed' }, 'PATCH')).status, 204)
    const updatePath = '/idea-edges/' + edge.id + '/update'
    assert.equal((await f.request(updatePath, undefined, { status: 'confirmed' })).status, 401)
    assert.equal((await f.request(updatePath, b, { status: 'confirmed' })).status, 404)
    assert.equal((await f.request(updatePath, a, { status: 'wrong' })).status, 400)
    assert.equal((await f.request(updatePath, a, { status: 'confirmed' })).status, 204)
    await f.request('/ideas/' + first.id + '/analyze', a, {})
    graph = await settle(f, a)
    assert.equal(graph.edges.length, 1); assert.equal(graph.edges[0].status, 'confirmed')
    assert.equal((await f.request(updatePath, a, { status: 'rejected' })).status, 204)
    await f.request('/ideas/' + second.id + '/analyze', a, {})
    assert.equal((await settle(f, a)).edges.length, 0)
    assert.ok((await f.request('/ideas', a)).data.ideas.some((i: Idea) => i.summary && i.tags.includes('阅读')))
  } finally { await f.close() }
})

test('模型伪造候选或返回部分无效关系时原子拒绝，错误不泄露模型数据', async () => {
  const f = await fixture({ ideaAnalyzer: async ({ candidates }) => ({ summary: '不应保存的摘要', tags: [], relations: [
    ...candidates.slice(0, 1).map(c => ({ target: c.id, type: 'depends_on', reason: '有效的候选' })),
    { target: 'foreign-id-private-key', type: 'combines', reason: 'private-key' },
  ] }) })
  try {
    const a = await signup(f)
    await create(f, a, '原文一'); await create(f, a, '原文二')
    const graph = await settle(f, a)
    assert.equal(graph.edges.length, 0)
    assert.ok(graph.ideas.every(i => i.analysis === 'failed' && !i.summary))
    assert.ok(!JSON.stringify(graph).includes('private-key'))
    assert.ok(graph.ideas.every(i => i.content.includes('原文')))
  } finally { await f.close() }
})

test('关联分析硬超时，模型不响应取消也不阻塞保存或关闭', async () => {
  const f = await fixture({ ideaAnalyzer: () => new Promise(() => {}), ideaTimeoutMs: 15 })
  try {
    const a = await signup(f)
    await create(f, a, '长时间分析')
    const graph = await settle(f, a)
    assert.equal(graph.ideas[0].analysis, 'failed')
    assert.match(graph.ideas[0].message, /超时/)
  } finally { await f.close() }
})

test('分析期间删除候选或自身，不恢复节点、不写入悬空关联', async () => {
  let release: (() => void) | undefined
  const f = await fixture({ ideaAnalyzer: async ({ idea, candidates }) => {
    if (candidates.length) await new Promise<void>(r => { release = r })
    return { summary: idea.title, tags: [], relations: candidates.map(c => ({ target: c.id, type: 'combines', reason: '可以组合' })) }
  } })
  try {
    const a = await signup(f), first = await create(f, a, '第一条')
    await settle(f, a)
    const second = await create(f, a, '第二条')
    await until(f, a, g => g.ideas.some(i => i.id === second.id && i.analysis === 'running'))
    await f.request('/ideas/' + first.id, a, {}, 'DELETE')
    release!()
    const graph = await settle(f, a)
    assert.equal(graph.ideas.length, 1); assert.equal(graph.edges.length, 0)
    assert.equal(graph.ideas[0].analysis, 'failed')
    await f.request('/ideas/' + second.id, a, {}, 'DELETE')
    assert.equal((await f.request('/ideas', a)).data.ideas.length, 0)
  } finally { release?.(); await f.close() }
})

test('灵感集生成计划复用画像、记录来源且请求幂等；不提取引用内容为画像', async () => {
  let received: AgentInput | undefined, memoryCalls = 0
  const agent: AgentExecutor = { async run(input) { received = input; return { status: 'ready', plan: {
    title: '阅读助手开发方案', understanding: '', completed: [], steps: ['先做最小版本'], body: '原型', sources: [], assumptions: [], nextAction: '写出问题生成器',
  } } } }
  const f = await fixture({ agent, memoryExtractor: async () => { memoryCalls++; return { updates: [] } } })
  try {
    const a = await signup(f), b = await signup(f, 'Bob')
    await f.request('/profile', a, { skills: '熟悉 Python' }, 'PATCH')
    const first = await create(f, a, '自动提问'), second = await create(f, a, '间隔复习')
    const payload = { ids: [first.id, second.id], goal: '两周内做出阅读助手', requestId: randomUUID() }
    assert.equal((await f.request('/ideas/plan', b, payload)).status, 404)
    assert.equal((await f.request('/ideas/plan', a, { ...payload, ids: [first.id, first.id] })).status, 400)
    const saved = await f.request('/ideas/plan', a, payload)
    assert.equal(saved.status, 202)
    assert.equal((await f.request('/ideas/plan', a, payload)).data.entryId, saved.data.entryId)
    assert.equal((await f.request('/ideas/plan', a, { ...payload, goal: '修改目标' })).status, 409)
    for (let i = 0; i < 100; i++) {
      const plan = (await f.request<AgentPlanResponse>('/entries/' + saved.data.entryId + '/plan', a)).data
      if (plan.status === 'ready') break
      await new Promise(r => setTimeout(r, 10))
    }
    assert.ok(received)
    assert.equal(received.profile.skills, '熟悉 Python'); assert.equal(memoryCalls, 0)
    assert.match(received.wish, /自动提问/); assert.match(received.wish, /间隔复习/); assert.match(received.wish, new RegExp(first.id))
    assert.equal((await f.request<{ entries: unknown[] }>('/entries', a)).data.entries.length, 1)
    const before = (await f.request<AgentPlanResponse>('/entries/' + saved.data.entryId + '/plan', a)).data
    assert.deepEqual(before.sourceIdeas, [first, second].map(idea => ({ id: idea.id, title: idea.title, deleted: false })))
    assert.equal((await f.request('/entries/' + saved.data.entryId + '/plan', b)).status, 404)
    await f.request('/ideas/' + first.id, a, {}, 'DELETE')
    const after = (await f.request<AgentPlanResponse>('/entries/' + saved.data.entryId + '/plan', a)).data
    assert.equal(after.status, 'ready')
    assert.deepEqual(after.plan, before.plan)
    assert.deepEqual(after.sourceIdeas, [{ id: first.id, title: first.title, deleted: true }, { id: second.id, title: second.title, deleted: false }])
    const detail = (await f.request<ViewAgentRunDetail>('/view/agent-runs/' + after.taskId, a)).data
    assert.deepEqual(detail.sourceIdeas, after.sourceIdeas)
    assert.deepEqual(detail.plan, before.plan)
    assert.ok(detail.events.some(event => event.kind === 'plan'))
    assert.equal((await f.request('/view/agent-runs/' + after.taskId, b)).status, 404)
  } finally { await f.close() }
})

test('旧数据无损迁移至当前版本，图谱和确认状态跨服务重启保留', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'wish-ideas-'))
  const dbPath = join(directory, 'test.sqlite')
  let f = await fixture({ dbPath, ideaAnalyzer: analyzer })
  try {
    const a = await signup(f), first = await create(f, a, '原始想法')
    await create(f, a, '组合想法')
    const before = await settle(f, a)
    await f.request('/idea-edges/' + before.edges[0].id, a, { status: 'confirmed' }, 'PATCH')
    await f.close()
    const old = new DatabaseSync(dbPath)
    old.exec('PRAGMA user_version = 8'); old.close()
    f = await fixture({ dbPath })
    const after = (await f.request<IdeaGraph>('/ideas', a)).data
    assert.equal(after.ideas.length, 2); assert.equal(after.edges[0].status, 'confirmed')
    assert.ok(after.ideas.some(i => i.id === first.id && i.content === first.content))
    const db = new DatabaseSync(dbPath, { readOnly: true })
    assert.equal(db.prepare('PRAGMA user_version').get()!.user_version, 13); db.close()
  } finally {
    await f.close()
    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep))
    rmSync(directory, { recursive: true, force: true })
  }
})

test('计划来源从旧数据库回填；删除后跨重启保留来源状态、计划及工作记录', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'wish-plan-ideas-'))
  const dbPath = join(directory, 'test.sqlite')
  const agent: AgentExecutor = { async run() { return { status: 'ready', plan: {
    title: '原始计划', understanding: '', completed: [], steps: ['动手实现'], body: '保留的成果', sources: [], assumptions: [], nextAction: '开始',
  } } } }
  let f = await fixture({ dbPath, agent })
  try {
    const a = await signup(f)
    const entry = (await f.request('/entries', a, { mode: 'input', text: '想做阅读助手' })).data.entry
    assert.deepEqual((await f.request<AgentPlanResponse>('/entries/' + entry.id + '/plan', a)).data.sourceIdeas, [])
    const imported = (await f.request('/ideas/import', a, { entryId: entry.id })).data.idea
    const second = await create(f, a, '复习提醒')
    const saved = await f.request('/ideas/plan', a, { ids: [imported.id, second.id], goal: '制作工具', requestId: randomUUID() })
    let ready: AgentPlanResponse | undefined
    for (let i = 0; i < 100; i++) {
      ready = (await f.request<AgentPlanResponse>('/entries/' + saved.data.entryId + '/plan', a)).data
      if (ready.status === 'ready') break
      await new Promise(r => setTimeout(r, 10))
    }
    assert.equal(ready!.status, 'ready')
    await f.close()
    const old = new DatabaseSync(dbPath)
    old.exec('DROP TABLE plan_idea_sources; PRAGMA user_version=10;')
    old.close()
    f = await fixture({ dbPath, agent })
    const importedSource = { id: imported.id, title: imported.title, deleted: false }
    assert.deepEqual((await f.request<AgentPlanResponse>('/entries/' + entry.id + '/plan', a)).data.sourceIdeas, [importedSource])
    const migrated = (await f.request<AgentPlanResponse>('/entries/' + saved.data.entryId + '/plan', a)).data
    assert.deepEqual(migrated.sourceIdeas, [importedSource, { id: second.id, title: second.title, deleted: false }])
    assert.equal((await f.request('/ideas/' + imported.id + '/delete', a, {})).status, 204)
    const path = '/view/agent-runs/' + migrated.taskId
    const detail = (await f.request<ViewAgentRunDetail>(path, a)).data
    assert.deepEqual(detail.sourceIdeas, [{ ...importedSource, deleted: true }, { id: second.id, title: second.title, deleted: false }])
    assert.deepEqual(detail.plan, ready!.plan)
    await f.close(); f = await fixture({ dbPath, agent })
    assert.deepEqual((await f.request<ViewAgentRunDetail>(path, a)).data, detail)
    assert.deepEqual((await f.request<AgentPlanResponse>('/entries/' + entry.id + '/plan', a)).data.sourceIdeas, [{ ...importedSource, deleted: true }])
    assert.equal((await f.request<IdeaGraph>('/ideas', a)).data.ideas.length, 1)
    assert.equal((await f.request('/ideas/' + imported.id, a, {}, 'DELETE')).status, 404)
    assert.deepEqual((await f.request<ViewAgentRunDetail>(path, a)).data.events, detail.events)
  } finally {
    await f.close()
    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep))
    rmSync(directory, { recursive: true, force: true })
  }
})

test('真实模型适配器只提供结构化关联工具，无搜索工具，兼容 SDK 返回结果', async () => {
  let calls = 0
  const server = createServer(async (req, res) => {
    assert.equal(req.url, '/chat/completions')
    let body = ''; for await (const chunk of req) body += chunk
    const payload = JSON.parse(body)
    assert.deepEqual(payload.tools.map((t: { function: { name: string } }) => t.function.name), ['connect_ideas'])
    calls++
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ id: 'mock', object: 'chat.completion', choices: [{ index: 0, finish_reason: 'tool_calls', message: {
      role: 'assistant', content: null, tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'connect_ideas', arguments: JSON.stringify({ summary: '短摘要', tags: [], relations: [] }) } }],
    } }] }))
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No address')
  try {
    const run = createIdeaAnalyzer({ baseURL: 'http://127.0.0.1:' + address.port, model: 'gpt-5.2-codex', apiKey: 'private-test-key' })
    const result = await run({ idea: { id: 'a', title: '问题生成', content: '根据文章提问', tags: [] }, candidates: [] }, AbortSignal.timeout(5000))
    assert.deepEqual(result, { summary: '短摘要', tags: [], relations: [] }); assert.equal(calls, 1)
  } finally { await new Promise<void>(r => server.close(() => r())) }
})
