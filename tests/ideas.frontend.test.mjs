import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { createServer } from 'vite'

test('灵感图谱：归档左栏、范围搜索、新建、移动、请求竞态及账号切换', async t => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://127.0.0.1:5173/#/ideas' })
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' })
  const { IdeaGraphPage } = await vite.ssrLoadModule('/src/IdeaGraphPage.tsx')
  const { deleteIdea } = await vite.ssrLoadModule('/src/api.ts')
  const originalFetch = globalThis.fetch
  const sample = (id, title, collectionId = null) => ({ id, title, collectionId, content: title + '的完整原文', summary: title + '摘要', tags: ['阅读'], sourceEntryId: null,
    analysis: 'ready', message: '', candidateCount: 2, createdAt: '2026-11-17T00:00:00Z' })
  const initial = () => ({ ideas: [sample('a', '自动提问'), sample('b', '间隔复习'), sample('c', '文章提取'), sample('d', '项目内提问', 'reading')], modelConfigured: true,
    collections: [{ id: 'reading', name: '阅读工具', description: '', createdAt: '2026-11-17T00:00:00Z' }, { id: 'empty', name: '空灵感集', description: '', createdAt: '2026-11-17T00:00:00Z' }],
    edges: [{ id: 'ab', source: 'a', target: 'b', type: 'combines', reason: '让问题进入复习队列', status: 'suggested' },
      { id: 'ac', source: 'a', target: 'c', type: 'depends_on', reason: '提问依赖文章内容', status: 'confirmed' }] })
  let graph = initial(), failCreate = false, expired = false, failRead = false, expiredCalls = 0, backCalls = 0, key = 0
  let delayRead, delayCreate, failUpdate = false
  const requests = []
  globalThis.fetch = async (path, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null
    requests.push({ path, method: options.method, body })
    assert.notEqual(options.method, 'PATCH', '页面修改操作应兼容魔搭入口')
    assert.notEqual(options.method, 'DELETE', '页面删除操作应兼容魔搭入口')
    if (expired) return Response.json({ error: '请先登录。' }, { status: 401 })
    const url = new URL(path, 'http://localhost')
    if (url.pathname === '/api/ideas' && options.method === 'GET') {
      if (failRead) return Response.json({ error: '暂时无法读取' }, { status: 500 })
      const scope = url.searchParams.get('collectionId')
      const ideas = graph.ideas.filter(idea => idea.collectionId === scope)
      const ids = new Set(ideas.map(idea => idea.id))
      const snapshot = { ...graph, ideas, edges: graph.edges.filter(edge => ids.has(edge.source) && ids.has(edge.target)) }
      if (delayRead) { const defer = delayRead; delayRead = null; await defer() }
      return Response.json(snapshot)
    }
    if (path === '/api/idea-collections' && options.method === 'POST') {
      if (failCreate) return Response.json({ error: '创建暂时失败，请重试' }, { status: 500 })
      if (delayCreate) { const defer = delayCreate; delayCreate = null; await defer() }
      const collection = { id: 'created-' + graph.collections.length, name: body.name, description: '', createdAt: '2026-11-20T00:00:00Z' }
      graph = { ...graph, collections: [...graph.collections, collection] }
      return Response.json({ collection }, { status: 201 })
    }
    if (path.startsWith('/api/idea-collections/')) {
      const id = path.split('/').at(-2)
      assert.equal(options.method, 'POST')
      if (path.endsWith('/delete')) {
        graph = { ...graph, collections: graph.collections.filter(collection => collection.id !== id), ideas: graph.ideas.map(idea => idea.collectionId === id ? { ...idea, collectionId: null } : idea) }
        return new Response(null, { status: 204 })
      }
      assert.equal(options.method, 'POST')
      assert.ok(path.endsWith('/update'))
      if (failUpdate) return Response.json({ error: '更新暂时失败，请重试' }, { status: 500 })
      graph = { ...graph, collections: graph.collections.map(collection => collection.id === id ? { ...collection, ...body } : collection) }
      return Response.json({ collection: graph.collections.find(collection => collection.id === id) })
    }
    if (path.endsWith('/move')) {
      const id = path.split('/').at(-2)
      graph = { ...graph, ideas: graph.ideas.map(idea => idea.id === id ? { ...idea, collectionId: body.collectionId } : idea) }
      return new Response(null, { status: 204 })
    }
    if (path.startsWith('/api/idea-edges/')) {
      assert.equal(options.method, 'POST')
      assert.ok(path.endsWith('/update'))
      const id = path.split('/').at(-2)
      if (failUpdate) return Response.json({ error: '更新暂时失败，请重试' }, { status: 500 })
      graph = { ...graph, edges: body.status === 'rejected' ? graph.edges.filter(edge => edge.id !== id) : graph.edges.map(edge => edge.id === id ? { ...edge, status: body.status } : edge) }
      return new Response(null, { status: 204 })
    }
    if (path.startsWith('/api/ideas/') && path.endsWith('/delete') && options.method === 'POST') {
      const id = path.split('/').at(-2)
      graph = { ...graph, ideas: graph.ideas.filter(idea => idea.id !== id), edges: graph.edges.filter(edge => edge.source !== id && edge.target !== id) }
      return new Response(null, { status: 204 })
    }
    throw new Error('Unexpected API ' + path)
  }
  const root = createRoot(document.getElementById('root'))
  const button = (text, scope = document) => [...scope.querySelectorAll('button')].find(button => button.textContent.trim() === text)
  const click = async (text, scope) => act(async () => { assert.ok(button(text, scope), 'Missing button: ' + text); button(text, scope).click() })
  const clickSelector = async selector => act(async () => { assert.ok(document.querySelector(selector), selector); document.querySelector(selector).dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
  const fill = async (selector, value) => act(async () => {
    const input = document.querySelector(selector)
    assert.ok(input, selector)
    const prototype = input.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  const onExpired = () => { expiredCalls++ }, onBack = () => { backCalls++ }
  const render = async () => act(async () => root.render(createElement(IdeaGraphPage, { key: ++key, onExpired, onBack })))
  const reset = async () => { graph = initial(); failCreate = expired = failRead = false; await render() }
  const node = title => document.querySelector('[aria-label="查看灵感：' + title + '"]')
  const nodes = () => document.querySelectorAll('[data-idea-node]').length
  const createRequests = () => requests.filter(request => request.path === '/api/idea-collections' && request.method === 'POST')
  try {
    await t.test('主体精简，节点键盘浏览、关系确认与忽略仍有效', async () => {
      await reset()
      assert.deepEqual([...document.querySelectorAll('.idea-main > section')].map(section => section.querySelector('h2').textContent), ['查找灵感', '灵感图谱'])
      assert.doesNotMatch(document.body.textContent, /记下一条灵感|从已有愿望导入|我的灵感集|围绕灵感集生成/)
      assert.equal(document.querySelector('.idea-archive-item[aria-current="page"]').textContent, '未归档')
      assert.equal(nodes(), 3)
      assert.equal(node('项目内提问'), null)
      await act(async () => node('自动提问').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
      assert.match(document.querySelector('.idea-map-wrap .idea-detail').textContent, /自动提问的完整原文/)
      assert.match(document.querySelector('.idea-detail').textContent, /自动提问 → 依赖于 → 文章提取/)
      failUpdate = true
      await click('确认关联')
      assert.match(document.querySelector('[role="alert"]').textContent, /更新暂时失败/)
      assert.ok(document.querySelector('.idea-edge--suggested'))
      failUpdate = false
      await click('确认关联')
      assert.equal(document.querySelector('.idea-edge--suggested'), null)
      assert.ok(document.querySelector('.idea-detail'))
      await click('忽略关联')
      assert.doesNotMatch(document.querySelector('.idea-detail').textContent, /让问题进入复习队列/)
      await act(async () => document.querySelector('.idea-relations .plan-link').click())
      assert.equal(document.querySelector('.idea-detail h2').textContent, '文章提取')
      await click('返回主页')
      assert.equal(backCalls, 1)
    })
    await t.test('搜索仅显示匹配节点和两端均匹配的连线，不强制带入邻居', async () => {
      await reset()
      await clickSelector('[aria-label="查看灵感：自动提问"]')
      await fill('input[type="search"]', '自动提问')
      assert.equal(nodes(), 1)
      assert.equal(document.querySelectorAll('.idea-edge').length, 0)
      await clickSelector('[aria-label="查看灵感：自动提问"]')
      assert.equal(nodes(), 1)
      assert.equal(document.querySelectorAll('.idea-relations li').length, 0)
      await fill('input[type="search"]', '阅读')
      assert.equal(nodes(), 3)
      assert.equal(document.querySelectorAll('.idea-edge').length, 2)
      await fill('input[type="search"]', '不存在')
      assert.equal(nodes(), 0)
      assert.match(document.querySelector('.idea-map-empty').textContent, /未找到相关灵感/)
      await click('清空搜索')
      assert.equal(nodes(), 3)
    })
    await t.test('左栏切换清空搜索；折叠展开保留当前范围、节点和搜索词', async () => {
      await reset()
      await fill('input[type="search"]', '自动提问')
      await click('阅读工具')
      assert.equal(document.querySelector('input[type="search"]').value, '')
      assert.equal(nodes(), 1)
      assert.ok(node('项目内提问'))
      await fill('input[type="search"]', '项目')
      await clickSelector('[aria-label="折叠归档左栏"]')
      assert.equal(document.querySelector('#idea-archive-content').hidden, true)
      assert.ok(document.querySelector('.idea-layout--collapsed'))
      assert.equal(nodes(), 1)
      await clickSelector('[aria-label="展开归档左栏"]')
      assert.equal(document.querySelector('input[type="search"]').value, '项目')
      assert.equal(document.querySelector('.idea-archive-item[aria-current="page"]').textContent, '阅读工具')
      await fill('input[type="search"]', '自动提问')
      assert.equal(nodes(), 0)
      await click('空灵感集')
      assert.match(document.querySelector('.idea-map-empty').textContent, /这个灵感集还没有灵感/)
      await click('未归档')
      assert.equal(nodes(), 3)
    })
    await t.test('切换时清空旧画布，迟到响应不覆盖当前范围；加载失败可重试', async () => {
      await reset()
      let release
      delayRead = () => new Promise(resolve => { release = resolve })
      await click('阅读工具')
      assert.equal(nodes(), 0)
      assert.match(document.querySelector('.idea-map-empty').textContent, /正在读取/)
      await click('空灵感集')
      await act(async () => release())
      assert.equal(document.querySelector('.idea-archive-item[aria-current="page"]').textContent, '空灵感集')
      assert.equal(nodes(), 0)
      failRead = true
      await click('阅读工具')
      assert.match(document.querySelector('[role="alert"]').textContent, /暂时无法读取/)
      assert.equal(nodes(), 0)
      failRead = false
      await click('刷新图谱')
      assert.ok(node('项目内提问'))
    })
    await t.test('左栏内新建：空名、重名、取消均不写入数据', async () => {
      await reset()
      const count = createRequests().length
      await click('＋ 新建灵感集')
      assert.equal(document.activeElement.id, 'idea-collection-name')
      assert.equal(document.querySelector('.dialog-overlay'), null)
      await fill('#idea-collection-name', '   ')
      assert.equal(button('创建').disabled, true)
      await act(async () => document.querySelector('#idea-new-collection-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })))
      assert.match(document.querySelector('#idea-collection-error').textContent, /请输入/)
      await fill('#idea-collection-name', ' 阅读工具 ')
      await click('创建')
      assert.match(document.querySelector('#idea-collection-error').textContent, /同名/)
      assert.equal(createRequests().length, count)
      await click('取消')
      await click('＋ 新建灵感集')
      assert.equal(document.querySelector('#idea-collection-name').value, '')
      assert.equal(document.querySelector('#idea-collection-error'), null)
    })
    await t.test('创建失败保留输入，成功去空格、切换并清空搜索，重复提交不重复创建，重载保留集合', async () => {
      await reset()
      await fill('input[type="search"]', '自动提问')
      await click('＋ 新建灵感集')
      await fill('#idea-collection-name', ' 新项目 ')
      failCreate = true
      await click('创建')
      assert.equal(document.querySelector('#idea-collection-name').value, ' 新项目 ')
      assert.match(document.querySelector('#idea-collection-error').textContent, /创建暂时失败/)
      assert.equal(document.querySelector('.idea-archive-item[aria-current="page"]').textContent, '未归档')
      failCreate = false
      let release
      delayCreate = () => new Promise(resolve => { release = resolve })
      const count = createRequests().length
      await act(async () => { button('创建').click(); button('创建').click() })
      assert.equal(createRequests().length, count + 1)
      assert.equal(button('取消').disabled, true)
      await act(async () => release())
      assert.equal(createRequests().at(-1).body.name, '新项目')
      assert.equal(document.querySelector('.idea-archive-item[aria-current="page"]').textContent, '新项目')
      assert.equal(document.querySelector('input[type="search"]').value, '')
      assert.equal(document.querySelector('#idea-new-collection-form'), null)
      assert.equal(nodes(), 0)
      await render()
      assert.ok(button('新项目'))
      await click('新项目')
      assert.equal(nodes(), 0)
      assert.match(document.querySelector('.idea-map-empty').textContent, /这个灵感集还没有灵感/)
    })
    await t.test('移动灵感后更新范围，集合内和未归档之间可往返', async () => {
      await reset()
      await clickSelector('[aria-label="查看灵感：自动提问"]')
      await click('移动到...')
      await click('📁 阅读工具')
      await click('确认移动')
      assert.equal(node('自动提问'), null)
      assert.equal(document.querySelector('.idea-detail'), null)
      assert.equal(nodes(), 2)
      await click('阅读工具')
      assert.ok(node('自动提问'))
      await clickSelector('[aria-label="查看灵感：自动提问"]')
      await click('移动到...')
      await click('📥 未归档')
      await click('确认移动')
      assert.equal(node('自动提问'), null)
      await click('未归档')
      assert.ok(node('自动提问'))
    })
    await t.test('集合编辑和删除保留灵感，删除当前集合回到未归档', async () => {
      await reset()
      await click('阅读工具')
      await clickSelector('[aria-label="编辑灵感集：阅读工具"]')
      await fill('.dialog-form input', '阅读项目')
      failUpdate = true
      await click('保存')
      assert.match(document.querySelector('[role="alert"]').textContent, /更新暂时失败/)
      assert.equal(document.querySelector('.dialog-form input').value, '阅读项目')
      failUpdate = false
      await click('保存')
      assert.equal(document.querySelector('.idea-archive-item[aria-current="page"]').textContent, '阅读项目')
      await clickSelector('[aria-label="编辑灵感集：阅读项目"]')
      window.confirm = () => true
      await click('删除灵感集')
      assert.equal(button('阅读项目'), undefined)
      assert.equal(document.querySelector('.idea-archive-item[aria-current="page"]').textContent, '未归档')
      assert.ok(node('项目内提问'))
    })
    await t.test('节点删除确认、外部删除同步和空状态', async () => {
      await reset()
      await clickSelector('[aria-label="查看灵感：自动提问"]')
      await click('删除灵感')
      await click('保留灵感')
      assert.ok(node('自动提问'))
      await click('删除灵感')
      await click('确认删除灵感')
      assert.equal(node('自动提问'), null)
      assert.equal(document.querySelectorAll('.idea-edge').length, 0)
      await act(async () => deleteIdea('b'))
      assert.equal(node('间隔复习'), null)
      await act(async () => deleteIdea('c'))
      assert.equal(nodes(), 0)
      assert.match(document.querySelector('.idea-map-empty').textContent, /暂无未归档灵感/)
    })
    await t.test('窄屏抽屉关闭及 Escape 保留范围和搜索，账号切换清除页面状态，过期交由登录处理', async () => {
      await reset()
      await fill('input[type="search"]', '自动提问')
      await click('归档')
      assert.ok(document.querySelector('.idea-archive--open'))
      assert.equal(document.body.style.overflow, 'hidden')
      await act(async () => document.querySelector('.idea-archive').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
      assert.equal(document.querySelector('.idea-archive--open'), null)
      assert.equal(document.body.style.overflow, '')
      assert.equal(document.querySelector('input[type="search"]').value, '自动提问')
      await click('归档')
      await click('阅读工具')
      assert.equal(document.querySelector('.idea-archive--open'), null)
      await click('＋ 新建灵感集')
      await fill('#idea-collection-name', '账号一草稿')
      graph = { ideas: [], edges: [], collections: [], modelConfigured: false }
      await render()
      assert.equal(document.querySelector('#idea-new-collection-form'), null)
      assert.equal(button('阅读工具'), undefined)
      assert.equal(document.querySelector('input[type="search"]').value, '')
      assert.equal(nodes(), 0)
      expired = true
      await render()
      assert.equal(expiredCalls, 1)
    })
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = originalFetch
    await vite.close(); dom.window.close()
  }
})
