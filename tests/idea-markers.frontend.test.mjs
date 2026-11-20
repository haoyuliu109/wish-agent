import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { createServer } from 'vite'

test('输入灵感标记：当前段落插入、空标记校验、失败保留与去重、四条状态和图谱入口', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://127.0.0.1:5173/' })
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
  const originalRaf = globalThis.requestAnimationFrame
  globalThis.requestAnimationFrame = callback => { queueMicrotask(() => callback(0)); return 1 }
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' })
  const { WishWorkspace } = await vite.ssrLoadModule('/src/WishWorkspace.tsx')
  const originalFetch = globalThis.fetch
  let batch = null, failSave = true, reads = 0
  const submissions = []
  globalThis.fetch = async (path, options = {}) => {
    if (path === '/api/entries') return Response.json({ entries: [] })
    assert.equal(path, '/api/wish-batches')
    if (options.method === 'POST') {
      const body = JSON.parse(options.body)
      submissions.push(body)
      if (failSave) throw new Error('offline')
      batch = { ...body, id: 'marked-batch', status: 'ready', processing: false, error: '', memoryError: '',
        steps: { save: 'done', split: 'done', plan: 'done', profile: 'done' }, entries: [
          { id: 1, text: '阅读助手', isIdea: true, ideaId: 'idea-1', ideaAnalysis: 'running' },
          { id: 2, text: '间隔复习', isIdea: true, ideaId: 'idea-2', ideaAnalysis: 'queued' },
          { id: 3, text: '通勤包', isIdea: false, ideaId: null, ideaAnalysis: null },
        ] }
      return Response.json({ batch }, { status: 202 })
    }
    reads++
    return Response.json({ batches: batch ? [batch] : [], nextCursor: null })
  }
  let root = createRoot(document.getElementById('root'))
  const onExpired = () => { throw new Error('不应退出登录') }
  const render = async accountId => act(async () => root.render(createElement(WishWorkspace, { accountId, key: accountId, onExpired })))
  const field = () => document.querySelector('#wish-message')
  const button = text => [...document.querySelectorAll('button')].find(b => b.textContent === text)
  const mark = async () => act(async () => button('插入 #灵感').click())
  const fill = async text => act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(field(), text)
    field().dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  const submit = async () => act(async () => document.querySelector('.workspace form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })))
  const rows = () => document.querySelectorAll('.wish-batch > p')
  try {
    await render(1)
    assert.ok(button('插入 #灵感'))
    assert.match(document.querySelector('#idea-marker-help').textContent, /#灵感\[灵感集名称\].*自动创建/)
    assert.ok([...document.querySelectorAll('.examples button')].some(button => button.textContent.includes('#灵感[阅读助手]')))
    await fill('第一段普通愿望\n\n第二段灵感\n继续说明')
    field().setSelectionRange(17, 17)
    await mark()
    assert.equal(field().value, '第一段普通愿望\n\n#灵感 第二段灵感\n继续说明')
    assert.equal(document.activeElement, field())
    const caret = field().selectionStart
    await mark()
    assert.equal((field().value.match(/#灵感/g) ?? []).length, 1)
    assert.equal(field().selectionStart, caret)
    await fill('#灵感\n\n普通愿望')
    await submit()
    assert.equal(submissions.length, 0)
    assert.match(document.querySelector('[role="alert"]').textContent, /需要填写内容/)
    assert.equal(field().value, '#灵感\n\n普通愿望')
    for (const text of ['#灵感[] 内容', '#灵感[缺括号 内容', '#灵感 [缺括号 内容', '#灵感[名称]', '#灵感[' + '字'.repeat(51) + '] 内容']) {
      await fill(text); await submit()
      assert.equal(submissions.length, 0)
      assert.equal(field().value, text)
      assert.match(document.querySelector('[role="alert"]').textContent, /名称需为|格式不正确|需要填写内容/)
    }
    const archived = '#灵感 [阅读助手]阅读助手和间隔复习'
    await fill(archived)
    field().setSelectionRange(archived.length, archived.length)
    await mark()
    assert.equal(field().value, archived)
    assert.equal(field().selectionStart, archived.length)
    await fill('字'.repeat(2000)); await mark()
    assert.equal(field().value.length, 2000)
    assert.match(document.querySelector('[role="alert"]').textContent, /超过 2000/)
    const raw = archived + '\n\n我想买通勤包'
    await fill(raw); await submit()
    assert.equal(field().value, raw)
    assert.equal(submissions.length, 1)
    failSave = false
    await submit()
    assert.equal(submissions.length, 2)
    assert.deepEqual(submissions[0], submissions[1])
    assert.equal(submissions[1].text, raw)
    assert.equal(field().value, '')
    assert.equal(rows().length, 4)
    const link = document.querySelector('.wish-ideas-link')
    assert.equal(link.textContent, '查看灵感图谱（2）')
    assert.equal(link.getAttribute('href'), '#/ideas')
    assert.equal(field().disabled, false)
    const stoppedReads = reads
    await act(async () => { await new Promise(r => setTimeout(r, 2150)) })
    assert.equal(reads, stoppedReads, '关联分析不计入批次锁定或轮询')
    await act(async () => root.unmount())
    root = createRoot(document.getElementById('root'))
    await render(1)
    assert.equal(rows().length, 4)
    assert.equal(document.querySelector('.wish-ideas-link').textContent, '查看灵感图谱（2）')
    assert.equal(field().disabled, false)
    const modes = [...document.querySelectorAll('.mode-switch button')]
    await act(async () => modes[1].click())
    assert.equal(button('插入 #灵感'), undefined)
    await act(async () => modes[0].click())
    await fill('#灵感 账号一的草稿')
    batch = null
    await render(2)
    assert.equal(field().value, '')
    assert.equal(document.querySelector('.wish-ideas-link'), null)
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = originalFetch
    if (originalRaf) globalThis.requestAnimationFrame = originalRaf; else delete globalThis.requestAnimationFrame
    await vite.close(); dom.window.close()
  }
})
