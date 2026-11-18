import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { createServer } from 'vite'

test('四步结束前阻止重复提交，刷新恢复锁定，失败结束解锁且只展示当前批次', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://127.0.0.1:5173' })
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' })
  const { WishWorkspace } = await vite.ssrLoadModule('/src/WishWorkspace.tsx')
  const originalFetch = globalThis.fetch
  let batch = null
  let posts = 0
  let reads = 0
  let releaseSave
  let delaySave = true
  globalThis.fetch = async (path, options = {}) => {
    if (path === '/api/entries') return Response.json({ entries: [] })
    assert.equal(path, '/api/wish-batches')
    if (options.method === 'POST') {
      posts++
      if (delaySave) await new Promise(resolve => { releaseSave = resolve })
      batch = { id: 'batch-' + posts, ...JSON.parse(options.body), entries: [{ id: 1, text: '内部拆分明细' }], status: 'queued', processing: true,
        error: '内部技术错误', steps: { save: 'done', split: 'running', plan: 'pending', profile: 'pending' } }
      return Response.json({ batch })
    }
    reads++
    return Response.json({ batches: batch ? [batch] : [], nextCursor: null })
  }
  let root = createRoot(document.getElementById('root'))
  const onExpired = () => { throw new Error('不应退出登录') }
  const render = accountId => root.render(createElement(WishWorkspace, { accountId, key: accountId, onExpired }))
  const rows = () => [...document.querySelectorAll('.wish-batch > p')].map(row => row.textContent.trim())
  const submit = () => document.querySelector('.workspace form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
  const fill = text => act(async () => {
    const field = document.querySelector('#wish-message')
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(field, text)
    field.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  const poll = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 2100)) })
  try {
    await act(async () => render(1))
    assert.equal(document.querySelector('.wish-batch'), null)
    await fill('我想学习 Python')
    await act(async () => submit())
    assert.equal(rows().length, 4)
    assert.equal(rows()[0], '正在保存愿望…')
    assert.equal(document.querySelector('.workspace button[type="submit"]').disabled, true)
    await act(async () => submit())
    assert.equal(posts, 1)
    await act(async () => releaseSave())
    assert.deepEqual(rows(), ['愿望已保存', 'Agent 正在拆分…', 'Agent 等待生成计划…', 'Agent 等待处理画像…'])
    assert.equal(document.querySelectorAll('.wish-batch button, .wish-batch summary, .wish-batch li').length, 0)
    assert.ok(!document.querySelector('.wish-batch').textContent.includes('内部'))
    await act(async () => submit())
    assert.equal(posts, 1)
    await act(async () => root.unmount())
    root = createRoot(document.getElementById('root'))
    await act(async () => render(1))
    assert.equal(rows().length, 4)
    assert.equal(document.querySelector('.workspace button[type="submit"]').disabled, true)
    batch = { ...batch, status: 'ready', steps: { save: 'done', split: 'done', plan: 'running', profile: 'failed' } }
    await poll()
    assert.match(rows()[3], /处理画像失败/)
    assert.equal(document.querySelector('.workspace button[type="submit"]').disabled, true)
    batch = { ...batch, processing: false, steps: { ...batch.steps, plan: 'done' } }
    await poll()
    assert.equal(document.querySelector('#wish-message').disabled, false)
    const endedReads = reads
    await poll()
    assert.equal(reads, endedReads)
    await fill('再输入一个愿望')
    assert.equal(document.querySelector('.workspace button[type="submit"]').disabled, false)
    delaySave = false
    await act(async () => submit())
    assert.equal(posts, 2)
    assert.equal(document.querySelectorAll('.wish-batch').length, 1)
    batch = { ...batch, processing: false, steps: { save: 'done', split: 'done', plan: 'done', profile: 'done' } }
    await poll()
    assert.deepEqual(rows(), ['愿望已保存', 'Agent 已拆分', 'Agent 已生成计划', 'Agent 已处理画像'])
    batch = null
    await act(async () => render(2))
    assert.equal(document.querySelector('.wish-batch'), null)
    assert.equal(document.querySelector('#wish-message').value, '')
  } finally {
    await act(async () => root.unmount())
    await vite.close()
    globalThis.fetch = originalFetch
    dom.window.close()
  }
})

test('画像失败展示具体原因，重试同一批次并恢复轮询，不重复提交愿望', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://127.0.0.1:5173' })
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' })
  const { WishWorkspace } = await vite.ssrLoadModule('/src/WishWorkspace.tsx')
  const originalFetch = globalThis.fetch
  let batch = { id: 'same-batch', status: 'ready', processing: false, entries: [], memoryError: '画像模型返回了无法解析的 JSON。',
    steps: { save: 'done', split: 'done', plan: 'done', profile: 'failed' } }
  let retries = 0
  let failRetry = true
  let release
  globalThis.fetch = async (path, options = {}) => {
    if (path === '/api/entries') return Response.json({ entries: [] })
    if (path === '/api/wish-batches/same-batch/retry') {
      assert.equal(options.method, 'POST')
      retries++
      if (failRetry) return Response.json({ error: '暂时无法连接，请重试。' }, { status: 503 })
      await new Promise(resolve => { release = resolve })
      batch = { ...batch, processing: true, memoryError: '', steps: { ...batch.steps, profile: 'running' } }
      return Response.json({ batch })
    }
    assert.equal(path, '/api/wish-batches')
    assert.notEqual(options.method, 'POST')
    return Response.json({ batches: [batch] })
  }
  const root = createRoot(document.getElementById('root'))
  const retryButton = () => [...document.querySelectorAll('button')].find(button => /重试画像/.test(button.textContent))
  try {
    await act(async () => root.render(createElement(WishWorkspace, { accountId: 1, onExpired: () => assert.fail('不应退出') })))
    assert.match(document.querySelector('.wish-batches').textContent, /无法解析的 JSON/)
    assert.equal(document.querySelectorAll('.wish-batch > p').length, 4)
    await act(async () => retryButton().click())
    assert.match(document.querySelector('.wish-batches').textContent, /暂时无法连接/)
    assert.equal(retryButton().disabled, false)
    failRetry = false
    await act(async () => retryButton().click())
    assert.equal(retryButton().disabled, true)
    assert.equal(document.querySelector('#wish-message').disabled, true)
    await act(async () => release())
    assert.match(document.querySelector('[data-step="profile"]').textContent, /正在处理画像/)
    assert.ok(!document.querySelector('.wish-batches').textContent.includes('无法解析'))
    batch = { ...batch, processing: false, steps: { ...batch.steps, profile: 'done' } }
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 2100)) })
    assert.match(document.querySelector('[data-step="profile"]').textContent, /已处理画像/)
    assert.equal(document.querySelector('#wish-message').disabled, false)
    assert.equal(retryButton(), undefined)
    assert.equal(retries, 2)
  } finally {
    release?.()
    await act(async () => root.unmount())
    await vite.close(); globalThis.fetch = originalFetch; dom.window.close()
  }
})
