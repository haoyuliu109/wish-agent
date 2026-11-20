import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { createServer } from 'vite'

test('仅输入模式展示历史灵感及指定标题：打字不刷新、链接只读查看计划、保存后更新', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://127.0.0.1:5173' })
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' })
  const { WishWorkspace } = await vite.ssrLoadModule('/src/WishWorkspace.tsx')
  const root = createRoot(document.getElementById('root'))
  const originalFetch = globalThis.fetch
  const savedPlan = { title: '英语学习计划', understanding: '', completed: [], steps: ['练口语'], body: '保存过的完整英语计划', sources: [], assumptions: [], nextAction: '每天练习' }
  const sample = (id, text) => ({ id: 'entry:' + id, text, entryId: id, taskId: 'saved-' + id })
  let recommendations = [sample(1, '我想花时间学英语'), sample(2, '去看一次展览'), sample(3, '练习钢琴'), sample(4, '读完那本书')]
  let fail = false, batch = null
  const requests = []
  globalThis.fetch = async (path, options = {}) => {
    requests.push({ path, method: options.method })
    if (path === '/api/recommendations') {
      if (fail) throw new Error('offline')
      return Response.json({ recommendations })
    }
    if (path === '/api/entries') {
      if (options.method === 'POST') return Response.json({ entry: { id: 20, mode: 'output', text: '现在有空', createdAt: new Date().toISOString() } }, { status: 201 })
      return Response.json({ entries: [] })
    }
    if (path === '/api/entries/20/plan') {
      recommendations = [sample(3, '输出新计划后重新排序的灵感')]
      return Response.json({ entryId: 20, taskId: 'output-20', status: 'ready', progress: [], sources: [],
        plan: { ...savedPlan, overview: [{ type: 'text', text: '已生成新的行动建议' }] } })
    }
    if (path === '/api/wish-batches') {
      if (options.method === 'POST') {
        batch = { id: 'new-batch', ...JSON.parse(options.body), entries: [{ id: 9, agentStatus: 'ready' }], processing: false,
          status: 'ready', steps: { save: 'done', split: 'done', plan: 'done', profile: 'done' }, memoryError: '', error: '' }
        recommendations = [sample(2, '去看一次展览'), sample(9, '新保存的灵感')]
        return Response.json({ batch }, { status: 202 })
      }
      return Response.json({ batches: batch ? [batch] : [] })
    }
    if (path === '/api/view/agent-runs/saved-1') return Response.json({ taskId: 'saved-1', entryId: 1, status: 'ready', plan: savedPlan })
    throw new Error('Unexpected endpoint: ' + path)
  }
  const render = active => act(async () => root.render(createElement(WishWorkspace, { accountId: 1, active, onExpired() { throw new Error('不应退出') } })))
  const list = () => document.querySelector('.historical-recommendations')
  const reads = () => requests.filter(request => request.path === '/api/recommendations').length
  try {
    await render(true)
    assert.equal(document.querySelector('#wish-message').value, '')
    assert.equal(list().querySelectorAll('li').length, 3)
    assert.equal(list().querySelector('h2').textContent, '你之前输入过这些')
    assert.equal(list().querySelector('ul').textContent, '我想花时间学英语去看一次展览练习钢琴')
    assert.ok(document.querySelector('form').compareDocumentPosition(list()) & window.Node.DOCUMENT_POSITION_FOLLOWING)
    const initialReads = reads()
    await act(async () => {
      const field = document.querySelector('#wish-message')
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(field, '现在正在写别的事')
      field.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    assert.equal(reads(), initialReads)
    assert.equal(list().querySelectorAll('li').length, 3)
    const link = list().querySelector('.plan-link')
    await act(async () => { link.focus(); link.click() })
    assert.match(document.querySelector('dialog').textContent, /保存过的完整英语计划/)
    assert.equal(document.querySelector('#wish-message').value, '现在正在写别的事')
    await act(async () => document.querySelector('[aria-label="关闭计划"]').click())
    assert.equal(document.activeElement, link)
    assert.ok(requests.every(request => request.method === 'GET'))
    await act(async () => document.querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })))
    assert.equal(document.querySelector('#wish-message').value, '')
    assert.equal(list().querySelectorAll('li').length, 2)
    assert.match(list().textContent, /新保存的灵感/)
    await act(async () => [...document.querySelectorAll('.mode-switch button')].find(button => button.textContent.includes('输出')).click())
    assert.equal(list(), null)
    const outputReads = reads()
    await act(async () => {
      const field = document.querySelector('#wish-message')
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(field, '现在有空')
      field.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    await act(async () => document.querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })))
    assert.match(document.querySelector('.agent-plan').textContent, /已生成新的行动建议/)
    assert.equal(list(), null)
    assert.equal(reads(), outputReads)
    await act(async () => [...document.querySelectorAll('.mode-switch button')].find(button => button.textContent.includes('输入')).click())
    assert.equal(list().querySelector('h2').textContent, '你之前输入过这些')
    assert.equal(list().querySelector('ul').textContent, '输出新计划后重新排序的灵感')
    fail = true
    await render(false)
    assert.equal(list(), null)
    await render(true)
    assert.equal(document.querySelector('#wish-message').disabled, false)
    assert.match(list().textContent, /输出新计划后重新排序的灵感/)
    fail = false
    recommendations = []
    await act(async () => window.dispatchEvent(new window.Event('focus')))
    assert.equal(list(), null)
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = originalFetch
    await vite.close(); dom.window.close()
  }
})

test('推荐删除后刷新，处理失败、会话失效及账号切换的迟到响应', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://127.0.0.1:5173' })
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' })
  const { HistoricalRecommendations } = await vite.ssrLoadModule('/src/HistoricalRecommendations.tsx')
  const { ideaDeletedEvent } = await vite.ssrLoadModule('/src/api.ts')
  const root = createRoot(document.getElementById('root'))
  const originalFetch = globalThis.fetch
  const first = { id: 'english', text: '以前想学英语', entryId: 1, taskId: 'saved-1' }
  let hook = () => Response.json({ recommendations: [first] })
  globalThis.fetch = async () => hook()
  let expired = 0
  const render = (account, revision = '') => act(async () => root.render(createElement(HistoricalRecommendations, {
    key: account, active: true, revision, onExpired() { expired++ },
  })))
  try {
    hook = () => { throw new Error('offline') }
    await render(1)
    assert.equal(document.querySelector('.historical-recommendations'), null)
    hook = () => Response.json({ recommendations: [first] })
    await render(1, 'loaded')
    assert.match(document.body.textContent, /以前想学英语/)
    hook = () => { throw new Error('offline') }
    await act(async () => window.dispatchEvent(new window.CustomEvent(ideaDeletedEvent, { detail: { id: 'english' } })))
    assert.equal(document.querySelector('.historical-recommendations'), null)
    let release
    hook = () => new Promise(resolve => { release = resolve })
    await render(1, 'pending')
    hook = () => Response.json({ recommendations: [{ ...first, id: 'bob', text: '另一个账号的灵感' }] })
    await render(2)
    await act(async () => release(Response.json({ recommendations: [first] })))
    assert.match(document.body.textContent, /另一个账号的灵感/)
    assert.ok(!document.body.textContent.includes('以前想学英语'))
    hook = () => Response.json({ error: '请登录' }, { status: 401 })
    await render(2, 'expired')
    assert.equal(expired, 1)
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = originalFetch
    await vite.close(); dom.window.close()
  }
})
