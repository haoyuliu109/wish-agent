import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { parseIdeaBlocks, insertIdeaMarker, removeIdeaMarkers } from '../../shared/ideaMarkers.ts'
import { createApp } from '../app.ts'
import { createBatchService, migrateBatches } from '../batches.ts'
import { createIdeaService, migrateIdeas } from '../ideas.ts'
import { createWishRecognizer, type SourcedWish, type WishRecognizer } from './recognition.ts'
import { emptyProfile, type WishBatch, type AgentPlan, type AgentPlanResponse } from '../../shared/types.ts'
import type { IdeaGraph } from '../../shared/ideas.ts'

const raw = '#灵感 做阅读助手并自动提问。\n根据答题安排间隔复习。\n\n我想买通勤包'
const recognized: SourcedWish[] = [
  { text: '买一个通勤包', sourceBlockId: 1 },
  { text: '#灵感 做一个自动提问的阅读助手', sourceBlockId: 0 },
  { text: '根据答题情况安排间隔复习', sourceBlockId: 0 },
]
const plan: AgentPlan = { title: '方案', understanding: '', completed: [], steps: ['做原型'], body: '原型开发安排', sources: [], assumptions: [], nextAction: '开始' }
const recognizer: WishRecognizer = { async recognize() { return ['普通愿望'] }, async recognizeBlocks() { return recognized } }
async function fixture(options: Partial<Parameters<typeof createApp>[0]> = {}) {
  const service = createApp({ dbPath: ':memory:', rateLimitMax: 100, recognizer,
    agent: { async run() { return { status: 'ready', plan } } }, memoryExtractor: async () => ({ updates: [] }), ...options })
  const server = service.app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No address')
  return {
    async request<T>(path: string, cookie?: string, body?: unknown, method?: string) {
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
const signup = async (f: Fixture, username = 'Alice') => (await f.request('/auth/register', undefined, { username, password: 'test-password' })).cookie!
const read = async (f: Fixture, cookie: string, id: string) => (await f.request<{ batch: WishBatch }>('/wish-batches/' + id, cookie)).data.batch
async function until(f: Fixture, cookie: string, id: string, predicate: (batch: WishBatch) => boolean = b => b.status === 'ready' && !b.processing) {
  for (let i = 0; i < 250; i++) {
    const batch = await read(f, cookie, id)
    if (predicate(batch)) return batch
    await new Promise(r => setTimeout(r, 10))
  }
  throw new Error('Batch did not settle')
}
const graph = async (f: Fixture, cookie: string) => (await f.request<IdeaGraph>('/ideas', cookie)).data

test('灵感段落边界、换行、连续标记、CRLF、内联及字面符号与空标记校验', () => {
  assert.deepEqual(parseIdeaBlocks('  #灵感 第一条\r\n接着说明\r\n#灵感 第二条\r\n\r\n普通愿望中提到 #灵感\r\n\r\n#灵感不是标记'), [
    { id: 0, text: '第一条\n接着说明', isIdea: true }, { id: 1, text: '第二条', isIdea: true },
    { id: 2, text: '普通愿望中提到 #灵感', isIdea: false }, { id: 3, text: '#灵感不是标记', isIdea: false },
  ])
  assert.deepEqual(parseIdeaBlocks('#灵感\n下一行才是内容'), [{ id: 0, text: '下一行才是内容', isIdea: true }])
  for (const input of ['#灵感', '#灵感 \n\n普通愿望', '#灵感 \n#灵感 有内容']) assert.throws(() => parseIdeaBlocks(input), /需要填写内容/)
  assert.deepEqual(parseIdeaBlocks(''), [])
})

test('快捷标记当前段落、保留其他段落和光标，重复插入不增加标记', () => {
  const text = '第一段\n继续描述\n\n第二段\n继续描述'
  const marked = insertIdeaMarker(text, text.length)
  assert.equal(marked.text, '第一段\n继续描述\n\n#灵感 第二段\n继续描述')
  assert.equal(marked.caret, text.length + 4)
  assert.deepEqual(insertIdeaMarker(marked.text, marked.caret), marked)
  assert.equal(insertIdeaMarker('', 0).text, '#灵感 ')
  assert.deepEqual(insertIdeaMarker('  内容', 0), { text: '  #灵感 内容', caret: 6 })
  assert.equal(insertIdeaMarker('第一段\n#灵感 第二段\n继续', 14).text, '第一段\n#灵感 第二段\n继续')
  for (const text of ['#灵感[阅读助手] 做原型\n继续说明', '#灵感 [小说创作]学习 AI 网文制作', '#灵感[尚未填完', '#灵感 [尚未填完']) {
    assert.deepEqual(insertIdeaMarker(text, text.length), { text, caret: text.length })
  }
})

test('归档标记解析名称与段落边界，正文中的标记保留，控制标记可移除', () => {
  const text = '  #灵感[ 阅读 助手 ] 第一条\r\n接着说明\r\n#灵感[学习工具]\r\n第二条\r\n#灵感 第三条\r\n\r\n普通内容 #灵感[阅读助手] 字面符号'
  assert.deepEqual(parseIdeaBlocks(text), [
    { id: 0, text: '第一条\n接着说明', isIdea: true, collectionName: '阅读 助手' },
    { id: 1, text: '第二条', isIdea: true, collectionName: '学习工具' },
    { id: 2, text: '第三条', isIdea: true },
    { id: 3, text: '普通内容 #灵感[阅读助手] 字面符号', isIdea: false },
  ])
  assert.deepEqual(parseIdeaBlocks('#灵感[' + '字'.repeat(50) + '] 内容')[0].collectionName, '字'.repeat(50))
  assert.equal(removeIdeaMarkers(text), '第一条\n接着说明\n\n第二条\n第三条\n\n普通内容 #灵感[阅读助手] 字面符号')
})

test('归档标记兼容括号前后的空格，保留段落边界并移除控制标记', () => {
  for (const before of ['', ' ', '\t', '　']) {
    for (const after of ['', ' ', '\t', '　']) {
      const text = '#灵感' + before + '[ 小说创作 ]' + after + '我希望学习一下ai网文制作'
      assert.deepEqual(parseIdeaBlocks(text), [{ id: 0, text: '我希望学习一下ai网文制作', isIdea: true, collectionName: '小说创作' }])
      assert.equal(removeIdeaMarkers(text), '我希望学习一下ai网文制作')
      assert.deepEqual(insertIdeaMarker(text, text.length), { text, caret: text.length })
    }
  }
  assert.deepEqual(parseIdeaBlocks('#灵感 [小说创作]\r\n学习 AI 网文制作\r\n#灵感 [小说创作]设定大唐背景\r\n\r\n#灵感 暂不分类'), [
    { id: 0, text: '学习 AI 网文制作', isIdea: true, collectionName: '小说创作' },
    { id: 1, text: '设定大唐背景', isIdea: true, collectionName: '小说创作' },
    { id: 2, text: '暂不分类', isIdea: true },
  ])
})

test('归档标记拒绝空名称、超长、嵌套或不完整括号及空正文', () => {
  for (const text of ['#灵感[] 内容', '#灵感[  ] 内容', '#灵感[' + '字'.repeat(51) + '] 内容', '#灵感 []内容', '#灵感 [  ]内容']) {
    assert.throws(() => parseIdeaBlocks(text), /名称需为 1–50 字/)
  }
  for (const text of ['#灵感[阅读助手 内容', '#灵感[[嵌套]] 内容', '#灵感[跨行\n名称] 内容', '#灵感[名称]] 内容', '#灵感 [阅读助手 内容', '#灵感 [[嵌套]]内容', '#灵感 [名称]]内容']) {
    assert.throws(() => parseIdeaBlocks(text), /归档标记格式不正确/)
  }
  for (const text of ['#灵感[阅读助手]', '#灵感[阅读助手] \n\n普通内容', '#灵感[阅读助手]\n#灵感 有内容', '#灵感 [阅读助手]', '#灵感 [阅读助手]\n\n普通内容']) {
    assert.throws(() => parseIdeaBlocks(text), /需要填写内容/)
  }
})

test('输入直接归档：已有集合复用、新集合自动创建、段落拆分与账号隔离，重复提交不增加记录', async () => {
  const text = '#灵感 [阅读助手]阅读与复习\n\n#灵感[新项目]做原型\n#灵感 [ 新项目 ] 加提醒\n\n#灵感 暂不分类\n\n买通勤包'
  const wishes: SourcedWish[] = [
    { text: '买通勤包', sourceBlockId: 4 }, { text: '加提醒', sourceBlockId: 2 },
    { text: '#灵感[模型伪造的集合] 阅读助手', sourceBlockId: 0 }, { text: '间隔复习', sourceBlockId: 0 },
    { text: '做原型', sourceBlockId: 1 }, { text: '暂不分类', sourceBlockId: 3 },
  ]
  const executed: string[] = []
  const analyses: { title: string; candidates: string[] }[] = []
  let failRecognition = true
  const f = await fixture({ recognizer: { async recognize() { throw new Error('Wrong path') }, async recognizeBlocks(blocks) {
    assert.deepEqual(blocks, parseIdeaBlocks(text))
    if (failRecognition) { failRecognition = false; return [] }
    return wishes
  } }, agent: { async run(input) { executed.push(input.wish); return { status: 'ready', plan } } },
  ideaAnalyzer: async ({ idea, candidates }) => {
    analyses.push({ title: idea.title, candidates: candidates.map(item => item.title) })
    return { summary: idea.title, tags: [], relations: [] }
  } })
  try {
    const a = await signup(f), b = await signup(f, 'Bobby')
    const existing = await f.request<{ collection: { id: string } }>('/idea-collections', a, { name: '阅读助手' })
    await f.request('/idea-collections', b, { name: '新项目' })
    for (const [index, cookie] of [a, b].entries()) {
      const body = { text, requestId: 'archive-marker-request-' + index }
      const saved = await f.request<{ batch: WishBatch }>('/wish-batches', cookie, body)
      if (index === 0) {
        const failed = await until(f, cookie, saved.data.batch.id, batch => batch.status === 'failed')
        assert.equal(failed.entries.length, 0)
        assert.equal((await graph(f, cookie)).collections.length, 1, '识别失败不创建新的灵感集')
        await f.request('/wish-batches/' + failed.id + '/retry', cookie, {})
      }
      const batch = await until(f, cookie, saved.data.batch.id)
      assert.equal(batch.text, text)
      assert.deepEqual(batch.entries.map(entry => entry.isIdea), [true, true, true, true, true, false])
      const unfiled = await graph(f, cookie)
      assert.deepEqual(unfiled.ideas.map(idea => idea.content), ['暂不分类'])
      assert.equal(unfiled.collections.length, 2)
      const reading = unfiled.collections.find(collection => collection.name === '阅读助手')!
      if (index === 0) assert.equal(reading.id, existing.data.collection.id)
      else assert.notEqual(reading.id, existing.data.collection.id)
      const project = unfiled.collections.find(collection => collection.name === '新项目')!
      const snapshots: IdeaGraph[] = []
      for (const [id, contents] of [[reading.id, ['阅读助手', '间隔复习']], [project.id, ['做原型', '加提醒']]] as const) {
        const result = (await f.request<IdeaGraph>('/ideas?collectionId=' + id, cookie)).data
        assert.deepEqual(result.ideas.map(idea => idea.content).sort(), [...contents].sort())
        assert.ok(result.ideas.every(idea => idea.collectionId === id))
        snapshots.push(result)
      }
      const replay = await f.request<{ batch: WishBatch }>('/wish-batches', cookie, body)
      assert.equal(replay.data.batch.id, batch.id)
      assert.deepEqual((await graph(f, cookie)).ideas, unfiled.ideas)
      assert.equal((await graph(f, cookie)).collections.length, 2)
      for (const snapshot of snapshots) {
        const after = (await f.request<IdeaGraph>('/ideas?collectionId=' + snapshot.ideas[0].collectionId, cookie)).data
        assert.deepEqual(after.ideas.map(idea => idea.id), snapshot.ideas.map(idea => idea.id))
      }
    }
    assert.equal(executed.length, 12)
    assert.ok(executed.every(wish => !wish.includes('#灵感')))
    assert.equal(analyses.length, 10)
    const groups = [['阅读助手', '间隔复习'], ['做原型', '加提醒'], ['暂不分类']]
    assert.ok(analyses.every(item => item.candidates.every(candidate => groups.find(group => group.includes(item.title))!.includes(candidate))))
  } finally { await f.close() }
})

test('混合输入一次拆分、多条灵感各有计划，仅收录标记段落，失败分析不锁住后续提交', async () => {
  let calls = 0, plainCalls = 0
  const executed: string[] = []
  const f = await fixture({ recognizer: { async recognize() { plainCalls++; return ['普通愿望'] }, async recognizeBlocks(blocks) {
    calls++; assert.deepEqual(blocks, parseIdeaBlocks(raw)); return recognized
  } }, agent: { async run(input) { executed.push(input.wish); return { status: 'ready', plan } } },
  ideaAnalyzer: () => new Promise(() => {}) })
  try {
    const a = await signup(f), b = await signup(f, 'Bobby')
    const body = { text: raw, requestId: 'marker-request-1' }
    const saved = await f.request<{ batch: WishBatch }>('/wish-batches', a, body)
    const batch = await until(f, a, saved.data.batch.id)
    assert.equal(calls, 1); assert.equal(plainCalls, 0)
    assert.equal(batch.text, raw)
    assert.deepEqual(batch.entries.map(e => e.isIdea), [true, true, false])
    assert.ok(batch.entries.slice(0, 2).every(e => e.ideaId && ['queued', 'running'].includes(e.ideaAnalysis!)))
    assert.equal(batch.entries[2].ideaId, null)
    assert.equal(executed.length, 3); assert.ok(executed.every(text => !text.includes('#灵感')))
    assert.equal(batch.processing, false)
    const ideas = await graph(f, a)
    assert.equal(ideas.ideas.length, 2); assert.ok(ideas.ideas.every(idea => !idea.content.includes('#灵感')))
    assert.equal((await graph(f, b)).ideas.length, 0)
    assert.equal((await f.request('/wish-batches/' + batch.id, b)).status, 404)
    assert.equal((await f.request<{ batch: WishBatch }>('/wish-batches', a, body)).data.batch.id, batch.id)
    assert.equal((await graph(f, a)).ideas.length, 2)
    const ordinary = await f.request<{ batch: WishBatch }>('/wish-batches', a, { text: '正文里出现 #灵感 的普通愿望', requestId: 'marker-plain-request' })
    await until(f, a, ordinary.data.batch.id)
    assert.equal(plainCalls, 1); assert.equal(calls, 1)
    assert.equal((await graph(f, a)).ideas.length, 2)
  } finally { await f.close() }
})

test('空标记同步拒绝；伪造段落、漏掉灵感、伪造收录字段、超限及空结果整批拒绝', async () => {
  let output: unknown = []
  const f = await fixture({ recognizer: { async recognize() { throw new Error('Wrong path') }, async recognizeBlocks() { return output as SourcedWish[] } } })
  try {
    const a = await signup(f)
    assert.equal((await f.request('/wish-batches', a, { text: '#灵感\n\n普通', requestId: 'empty-marker-request' })).status, 400)
    for (const text of ['#灵感[] 内容', '#灵感[缺括号 内容', '#灵感 [缺括号 内容', '#灵感[名称]', '#灵感[' + '字'.repeat(51) + '] 内容']) {
      assert.equal((await f.request('/wish-batches', a, { text, requestId: 'invalid-archive-marker' })).status, 400)
    }
    assert.equal((await f.request<{ batches: WishBatch[] }>('/wish-batches', a)).data.batches.length, 0)
    const saved = await f.request<{ batch: WishBatch }>('/wish-batches', a, { text: raw, requestId: 'invalid-marker-request' })
    const failures = [[], [{ text: '伪造来源', sourceBlockId: 20 }], [{ text: '只返回普通愿望', sourceBlockId: 1 }],
      [{ text: '伪造字段', sourceBlockId: 0, isIdea: true }], [{ text: '#灵感 ', sourceBlockId: 0 }],
      [{ text: '伪造集合', sourceBlockId: 0, collectionName: '伪造' }],
      Array.from({ length: 31 }, () => ({ text: '超限', sourceBlockId: 0 }))]
    for (const [index, invalid] of failures.entries()) {
      if (index) { output = invalid; await f.request('/wish-batches/' + saved.data.batch.id + '/retry', a, {}) }
      const failed = await until(f, a, saved.data.batch.id, b => b.status === 'failed')
      assert.equal(failed.entries.length, 0); assert.equal(failed.text, raw)
      assert.equal((await graph(f, a)).ideas.length, 0)
    }
    output = recognized
    await f.request('/wish-batches/' + saved.data.batch.id + '/retry', a, {})
    assert.equal((await until(f, a, saved.data.batch.id)).entries.length, 3)
    assert.equal((await graph(f, a)).ideas.length, 2)
  } finally { await f.close() }
})

test('分析失败保留计划；删除节点后画像重试、计划重跑和重复提交不恢复节点', async () => {
  let profileFails = true
  const f = await fixture({ memoryExtractor: async () => { if (profileFails) throw new Error('profile fails'); return { updates: [] } },
    ideaAnalyzer: async () => { throw new Error('analysis fails') } })
  try {
    const a = await signup(f), body = { text: raw, requestId: 'marker-deletion-request' }
    const saved = await f.request<{ batch: WishBatch }>('/wish-batches', a, body)
    const batch = await until(f, a, saved.data.batch.id)
    assert.equal(batch.steps.plan, 'done'); assert.equal(batch.steps.profile, 'failed')
    const ideas = await graph(f, a)
    assert.ok(ideas.ideas.every(i => i.analysis === 'failed'))
    const original = ideas.ideas.find(idea => idea.id === batch.entries[0].ideaId)!
    const source = { id: original.id, title: original.title, deleted: false }
    const planPath = '/entries/' + batch.entries[0].id + '/plan'
    assert.deepEqual((await f.request<AgentPlanResponse>(planPath, a)).data.sourceIdeas, [source])
    await f.request('/ideas/' + batch.entries[0].ideaId, a, {}, 'DELETE')
    profileFails = false
    await f.request('/wish-batches/' + batch.id + '/retry', a, {})
    await until(f, a, batch.id)
    const entry = batch.entries[0]
    const task = await f.request<{ taskId: string }>('/entries/' + entry.id + '/plan', a)
    await f.request('/entries/' + entry.id + '/plan/run', a, { taskId: task.data.taskId })
    await f.request('/wish-batches', a, body)
    const after = await read(f, a, batch.id)
    assert.equal(after.entries[0].isIdea, true); assert.equal(after.entries[0].ideaId, null)
    assert.equal((await graph(f, a)).ideas.length, 1)
    assert.deepEqual((await f.request<AgentPlanResponse>(planPath, a)).data.sourceIdeas, [{ ...source, deleted: true }])
  } finally { await f.close() }
})

test('灵感创建失败时整批回滚，愿望、任务和图谱不会部分保存', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`PRAGMA foreign_keys=ON; CREATE TABLE users(id INTEGER PRIMARY KEY); INSERT INTO users VALUES(1);
    CREATE TABLE entries(id INTEGER PRIMARY KEY,user_id INTEGER,mode TEXT,text TEXT,created_at INTEGER);
    CREATE TABLE agent_tasks(id INTEGER PRIMARY KEY,entry_id INTEGER,user_id INTEGER,status TEXT,created_at INTEGER);`)
  migrateBatches(db); migrateIdeas(db)
  const ideas = createIdeaService(db)
  let imports = 0
  const batches = createBatchService(db, { recognizer, ideas: { ensureCollection: ideas.ensureCollection, importEntry(userId, entryId) {
    const result = ideas.importEntry(userId, entryId); if (++imports === 2) throw new Error('storage failure'); return result
  } }, tasks: { create(entryId, userId) { db.prepare('INSERT INTO agent_tasks VALUES(?,?,?, ?,?)').run(entryId, entryId, userId, 'queued', 1) }, kick() {} } })
  try {
    const text = raw.replace('#灵感 ', '#灵感[自动创建] ')
    const batch = batches.create(1, text, 'rollback-marked-request', emptyProfile())
    for (let i = 0; i < 100 && batches.get(batch.id, 1).status !== 'failed'; i++) await new Promise(r => setTimeout(r, 10))
    assert.equal(batches.get(batch.id, 1).status, 'failed')
    for (const table of ['entries', 'agent_tasks', 'wish_batch_entries', 'ideas', 'plan_idea_sources', 'idea_collections']) assert.equal(db.prepare('SELECT count(*) AS n FROM ' + table).get()!.n, 0)
    batches.retry(batch.id, 1)
    for (let i = 0; i < 100 && batches.get(batch.id, 1).status !== 'ready'; i++) await new Promise(r => setTimeout(r, 10))
    assert.equal(batches.get(batch.id, 1).status, 'ready')
    assert.equal(ideas.graph(1).collections.length, 1)
    const collectionId = ideas.graph(1).collections[0].id
    assert.equal(ideas.graph(1, collectionId).ideas.length, 2)
    assert.equal(ideas.graph(1).ideas.length, 0)
    batches.create(1, text, 'rollback-marked-request', emptyProfile())
    assert.equal(ideas.graph(1, collectionId).ideas.length, 2)
  } finally { await batches.close(); await ideas.close(); db.close() }
})

test('v9 无损迁移，旧文字不重新解释，新标记跨重启和重复迁移保持幂等', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'wish-marker-'))
  const dbPath = join(directory, 'test.sqlite')
  let f = await fixture({ dbPath })
  try {
    const a = await signup(f)
    const oldBatch = await f.request<{ batch: WishBatch }>('/wish-batches', a, { text: '旧愿望', requestId: 'old-marker-request' })
    await until(f, a, oldBatch.data.batch.id)
    await f.close()
    const old = new DatabaseSync(dbPath)
    old.prepare('UPDATE wish_batches SET text=? WHERE id=?').run('#灵感 旧版本文字', oldBatch.data.batch.id)
    old.exec('ALTER TABLE wish_batches DROP COLUMN has_idea_markers; ALTER TABLE wish_batch_entries DROP COLUMN is_idea; PRAGMA user_version=9;')
    old.close()
    f = await fixture({ dbPath })
    assert.equal((await read(f, a, oldBatch.data.batch.id)).entries[0].isIdea, false)
    assert.equal((await graph(f, a)).ideas.length, 0)
    const body = { text: raw, requestId: 'restart-marked-request' }
    const marked = await f.request<{ batch: WishBatch }>('/wish-batches', a, body)
    const before = await until(f, a, marked.data.batch.id)
    await f.close(); f = await fixture({ dbPath })
    const after = await read(f, a, marked.data.batch.id)
    assert.deepEqual(after.entries.map(e => e.ideaId), before.entries.map(e => e.ideaId))
    assert.equal((await graph(f, a)).ideas.length, 2)
    await f.request('/wish-batches', a, body)
    assert.equal((await graph(f, a)).ideas.length, 2)
    const db = new DatabaseSync(dbPath, { readOnly: true })
    assert.equal(db.prepare('PRAGMA user_version').get()!.user_version, 13); db.close()
  } finally { await f.close(); assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep)); rmSync(directory, { recursive: true, force: true }) }
})

test('真实 SDK 对带标记的混合批次只调用一次来源识别工具，生成节点及关联', async () => {
  let calls = 0
  const modelServer = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk
    const payload = JSON.parse(body)
    assert.deepEqual(payload.tools.map((t: { function: { name: string } }) => t.function.name), ['identify_wishes_with_sources'])
    const blocks = JSON.parse(payload.messages.at(-1).content).blocks
    assert.equal(blocks[0].isIdea, true); assert.equal(blocks[1].isIdea, false)
    assert.equal(blocks[0].collectionName, undefined)
    assert.ok(!blocks[0].text.includes('#灵感'))
    calls++
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ id: 'mock', object: 'chat.completion', choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null,
      tool_calls: [{ id: 'identify', type: 'function', function: { name: 'identify_wishes_with_sources', arguments: JSON.stringify({ wishes: recognized }) } }],
    } }] }))
  }).listen(0, '127.0.0.1')
  await once(modelServer, 'listening')
  const address = modelServer.address()
  if (!address || typeof address === 'string') throw new Error('No address')
  const f = await fixture({ recognizer: createWishRecognizer({ baseURL: 'http://127.0.0.1:' + address.port, model: 'test', apiKey: 'test-key' }),
    ideaAnalyzer: async ({ idea, candidates }) => ({ summary: idea.title, tags: ['阅读'], relations: candidates.slice(0, 1).map(c => ({ target: c.id, type: 'combines', reason: '提问结果可加入复习安排' })) }) })
  try {
    const a = await signup(f)
    const saved = await f.request<{ batch: WishBatch }>('/wish-batches', a, { text: raw.replace('#灵感 ', '#灵感[阅读助手] '), requestId: 'sdk-marked-request' })
    const batch = await until(f, a, saved.data.batch.id)
    assert.equal(calls, 1); assert.equal(batch.entries.length, 3)
    assert.equal((await graph(f, a)).ideas.length, 0)
    const collectionId = (await graph(f, a)).collections[0].id
    const result = (await f.request<IdeaGraph>('/ideas?collectionId=' + collectionId, a)).data
    assert.equal(result.ideas.length, 2); assert.equal(result.edges.length, 1)
    assert.equal(result.edges[0].status, 'suggested')
  } finally { await f.close(); await new Promise<void>(r => modelServer.close(() => r())) }
})
