import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { createServer } from 'vite'

test('灵感图谱：节点浏览、关系确认与忽略、搜索、保存失败保留、灵感集计划与账号切换', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://127.0.0.1:5173/#/ideas' })
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' })
  const { IdeaGraphPage } = await vite.ssrLoadModule('/src/IdeaGraphPage.tsx')
  const originalFetch = globalThis.fetch
  const sample = (id, title) => ({ id, title, content: title + '的完整原文', summary: title + '摘要', tags: ['阅读'], sourceEntryId: null,
    analysis: 'ready', message: '', candidateCount: 2, createdAt: '2026-11-17T00:00:00Z' })
  let graph = { ideas: [sample('a', '自动提问'), sample('b', '间隔复习'), sample('c', '文章提取')], modelConfigured: true, edges: [
    { id: 'ab', source: 'a', target: 'b', type: 'combines', reason: '让问题进入复习队列', status: 'suggested' },
    { id: 'ac', source: 'a', target: 'c', type: 'depends_on', reason: '提问依赖文章内容', status: 'confirmed' },
  ] }
  let failSave = false, failPlan = true, expired = false, expiredCalls = 0, backCalls = 0
  const requests = []
  globalThis.fetch = async (path, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null
    requests.push({ path, method: options.method, body })
    if (expired) return Response.json({ error: '请先登录。' }, { status: 401 })
    if (path === '/api/ideas' && options.method === 'GET') return Response.json(graph)
    if (path === '/api/ideas' && options.method === 'POST') {
      if (failSave) throw new Error('offline')
      const idea = { ...sample('d', body.title), content: body.content, tags: body.tags }
      graph = { ...graph, ideas: [...graph.ideas, idea] }
      return Response.json({ idea }, { status: 201 })
    }
    if (path.startsWith('/api/idea-edges/')) {
      const id = path.split('/').at(-1)
      graph = { ...graph, edges: body.status === 'rejected' ? graph.edges.filter(e => e.id !== id) : graph.edges.map(e => e.id === id ? { ...e, status: body.status } : e) }
      return new Response(null, { status: 204 })
    }
    if (path === '/api/ideas/plan') {
      if (failPlan) throw new Error('offline')
      return Response.json({ entryId: 42 }, { status: 202 })
    }
    if (path === '/api/entries/42/plan') return Response.json({ entryId: 42, taskId: 'plan-42', status: 'ready', memory: { load: 'loaded', save: 'unchanged' }, sources: [], progress: [],
      plan: { title: '灵感组合开发方案', understanding: '把阅读与复习结合', steps: ['实现文章提取'], body: '两周内做原型', completed: [], sources: [], assumptions: [], nextAction: '创建项目' },
    })
    if (path === '/api/ideas/d' && options.method === 'DELETE') {
      graph = { ...graph, ideas: graph.ideas.filter(i => i.id !== 'd') }
      return new Response(null, { status: 204 })
    }
    throw new Error('Unexpected API ' + path)
  }
  const root = createRoot(document.getElementById('root'))
  const button = text => [...document.querySelectorAll('button')].find(b => b.textContent === text)
  const click = async text => { assert.ok(button(text), 'Missing button: ' + text); await act(async () => button(text).click()) }
  const fill = async (selector, value) => act(async () => {
    const input = document.querySelector(selector)
    assert.ok(input, selector)
    const prototype = input.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  const onExpired = () => { expiredCalls++ }, onBack = () => { backCalls++ }
  const render = async key => act(async () => root.render(createElement(IdeaGraphPage, { key, onExpired, onBack })))
  const node = title => document.querySelector('[aria-label="查看灵感：' + title + '"]')
  try {
    await render(1)
    assert.equal(document.querySelectorAll('[data-idea-node]').length, 3)
    await act(async () => node('自动提问').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    assert.match(document.querySelector('.idea-detail').textContent, /自动提问的完整原文/)
    assert.match(document.querySelector('.idea-detail').textContent, /提问依赖文章内容/)
    assert.match(document.querySelector('.idea-detail').textContent, /自动提问 → 依赖于 → 文章提取/)
    await click('确认关联')
    assert.equal(document.querySelector('.idea-edge--suggested'), null)
    await click('加入灵感集')
    assert.match(document.querySelector('.idea-collection').textContent, /自动提问/)
    await act(async () => document.querySelector('.idea-relations .plan-link').click())
    assert.match(document.querySelector('.idea-detail h2').textContent, /间隔复习/)
    await click('加入灵感集')
    await fill('.idea-main > .idea-form textarea', '做一个阅读复习工具')
    await click('围绕灵感集生成开发方案')
    assert.match(document.querySelector('[role="alert"]').textContent, /无法连接/)
    assert.equal(document.querySelector('.idea-main > .idea-form textarea').value, '做一个阅读复习工具')
    failPlan = false
    await click('围绕灵感集生成开发方案')
    const plans = requests.filter(r => r.path === '/api/ideas/plan')
    assert.equal(plans.length, 2); assert.deepEqual(plans[0].body, plans[1].body)
    assert.deepEqual(plans[0].body.ids, ['a', 'b'])
    assert.match(document.querySelector('.plan-result').textContent, /灵感组合开发方案/)
    await click('忽略关联')
    assert.ok(!document.querySelector('.idea-detail').textContent.includes('让问题进入复习队列'))
    await fill('input[type="search"]', '文章提取')
    assert.equal(document.querySelectorAll('.idea-list-item').length, 1)
    await fill('input[type="search"]', '找不到的内容')
    assert.match(document.querySelector('.idea-list').textContent, /没有找到/)
    await fill('input[type="search"]', '')
    await fill('.idea-library .idea-form input', '新灵感草稿')
    await fill('.idea-library .idea-form textarea', '失败也要保留的原文')
    failSave = true; await click('保存灵感')
    assert.equal(document.querySelector('.idea-library .idea-form textarea').value, '失败也要保留的原文')
    failSave = false; await click('保存灵感')
    assert.equal(document.querySelector('.idea-library .idea-form textarea').value, '')
    assert.match(document.querySelector('.idea-detail h2').textContent, /新灵感草稿/)
    await click('删除灵感'); await click('保留灵感')
    assert.ok(node('新灵感草稿'))
    await click('删除灵感'); await click('确认删除灵感')
    assert.equal(node('新灵感草稿'), null)
    await click('返回主页'); assert.equal(backCalls, 1)
    graph = { ideas: [], edges: [], modelConfigured: false }
    await render(2)
    assert.equal(document.querySelectorAll('[data-idea-node]').length, 0)
    assert.equal(document.querySelector('.idea-collection').textContent, '')
    assert.equal(document.querySelector('.plan-result'), null)
    assert.match(document.body.textContent, /模型尚未配置/)
    expired = true
    await fill('.idea-library .idea-form input', '账号过期')
    await fill('.idea-library .idea-form textarea', '原文')
    await click('保存灵感'); assert.equal(expiredCalls, 1)
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = originalFetch
    await vite.close(); dom.window.close()
  }
})
