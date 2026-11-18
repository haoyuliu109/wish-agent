import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { createServer } from 'vite'

test('概述链接与原计划弹窗：完整内容、草案、焦点、错误恢复及迟到响应', async t => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://127.0.0.1:5173' })
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' })
  const { PlanResult } = await vite.ssrLoadModule('/src/AgentPlanPanel.tsx')
  const root = createRoot(document.getElementById('root'))
  const originalFetch = globalThis.fetch
  const requests = []
  const saved = { title: '原始完整方案', understanding: '原始说明', completed: ['实际准备'], steps: ['第一步'],
    body: '完整正文'.repeat(500) + '\n末尾验收标准\n<script>alert(1)</script>\n[危险](javascript:alert%281%29)',
    sources: [{ title: '资料', url: 'https://example.org/guide' }], assumptions: ['原始假设'], nextAction: '原始下一步',
    relatedEntries: [{ entryId: 99, reason: '不能显示的匹配原因', text: '不能显示的关联愿望' }] }
  const plan = { ...saved, title: '不显示的汇总标题', body: '不显示的汇总长文', overview: [
    { type: 'text', text: '这次去超市，可以买 ' }, ...[1, 2, 3, 4, 1].flatMap((entryId, index) => [
      { type: 'plan', label: '商品' + (index + 1), entryId, taskId: 'saved-' + entryId },
      { type: 'text', text: index === 4 ? '。' : '、' },
    ]),
  ] }
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
  const detail = (id, status = 'ready') => ({ taskId: 'saved-' + id, entryId: id, status, plan: saved })
  let hook = path => json(detail(Number(path.at(-1))))
  globalThis.fetch = async (path, options) => { requests.push({ path, options }); return hook(path) }
  const links = () => [...document.querySelectorAll('.plan-link')]
  const open = async index => { await act(async () => { links()[index].focus(); links()[index].click() }) }
  const close = async () => { await act(async () => document.querySelector('[aria-label="关闭计划"]').click()) }
  const text = () => document.body.textContent
  try {
    await act(async () => root.render(createElement(PlanResult, { plan })))
    await t.test('概述支持五项，点击只读绑定的原任务，正文完整且安全，关闭恢复焦点', async () => {
      assert.equal(links().length, 5)
      assert.match(text(), /这次去超市，可以买 商品1、商品2、商品3、商品4、商品5。/)
      assert.ok(!text().includes('不显示的汇总长文'))
      await open(0)
      assert.equal(document.querySelector('dialog').getAttribute('open'), '')
      assert.match(text(), /末尾验收标准/)
      assert.match(text(), /原始假设/)
      assert.match(text(), /原始下一步/)
      assert.ok(!text().includes('关联的愿望'))
      assert.ok(!text().includes('不能显示的匹配原因'))
      assert.equal(document.querySelectorAll('dialog script, dialog img').length, 0)
      assert.ok([...document.querySelectorAll('dialog a')].every(link => link.href.startsWith('https://')))
      const first = document.querySelector('[aria-label="关闭计划"]')
      const last = document.querySelector('dialog a[href]')
      await act(async () => first.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true })))
      assert.equal(document.activeElement, last)
      await close()
      assert.equal(document.querySelector('dialog'), null)
      assert.equal(document.activeElement, links()[0])
      assert.equal(document.body.style.overflow, '')
      assert.match(requests[0].path, /\/view\/agent-runs\/saved-1$/)
      assert.ok(requests.every(request => request.options.method === 'GET'))
    })
    await t.test('同计划的另一商品复用原任务，Esc关闭；阶段成果明确标注', async () => {
      hook = () => json(detail(1, 'failed'))
      await open(4)
      assert.match(text(), /已保存的阶段草案/)
      assert.match(requests.at(-1).path, /saved-1$/)
      await act(async () => document.querySelector('dialog').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
      assert.equal(document.querySelector('dialog'), null)
      assert.equal(document.activeElement, links()[4])
    })
    await t.test('错误和不可访问可重试，不展示别的愿望或任务的正文', async () => {
      hook = () => json({ error: 'not owned' }, 404)
      await open(1)
      assert.match(document.querySelector('[role="alert"]').textContent, /当前账号无法访问/)
      hook = () => json(detail(2))
      await act(async () => [...document.querySelectorAll('dialog button')].find(button => button.textContent.includes('重试')).click())
      assert.match(text(), /末尾验收标准/)
      await close()
      hook = () => json(detail(99))
      await open(1)
      assert.match(document.querySelector('[role="alert"]').textContent, /暂时不可用/)
      assert.equal(document.querySelector('dialog .plan-markdown'), null)
      await close()
    })
    await t.test('关闭后的迟到响应不污染新弹窗，卸载关闭弹窗并释放页面滚动', async () => {
      let resolveOld
      hook = () => new Promise(resolve => { resolveOld = resolve })
      await open(0)
      assert.match(text(), /正在读取/)
      await close()
      hook = () => json({ ...detail(3), plan: { ...saved, title: '第三项计划' } })
      await open(2)
      await act(async () => resolveOld(json({ ...detail(1), plan: { ...saved, title: '过期计划' } })))
      assert.match(text(), /第三项计划/)
      assert.ok(!text().includes('过期计划'))
      await act(async () => root.render(createElement(PlanResult, { plan: saved })))
      assert.equal(document.querySelector('dialog'), null)
      assert.equal(document.body.style.overflow, '')
      assert.match(text(), /末尾验收标准/)
      assert.ok(!text().includes('关联的愿望'))
    })
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = originalFetch
    await vite.close()
    dom.window.close()
  }
})
