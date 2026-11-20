import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { createServer } from 'vite'

test('计划末尾删除原始灵感：来源绑定、取消、失败重试、重复点击、已删除状态与嵌套弹窗', async t => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://127.0.0.1:5173' })
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' })
  const { PlanResult } = await vite.ssrLoadModule('/src/AgentPlanPanel.tsx')
  const { ViewPage } = await vite.ssrLoadModule('/src/ViewPage.tsx')
  const { deleteIdea } = await vite.ssrLoadModule('/src/api.ts')
  const root = createRoot(document.getElementById('root'))
  const originalFetch = globalThis.fetch
  const requests = []
  const plan = { title: '做一个阅读助手', understanding: '', completed: [], steps: ['写出原型'], body: '保留的计划正文', sources: [], assumptions: [], nextAction: '开始行动' }
  const source = { id: 'real-source-id', title: '原始灵感标题', deleted: false }
  const second = { id: 'another-source-id', title: '另一条灵感', deleted: false }
  let response = () => new Response(null, { status: 204 })
  globalThis.fetch = async (path, options) => { requests.push({ path, options }); return response(path, options) }
  const button = (text, scope = document) => [...scope.querySelectorAll('button')].find(button => button.textContent === text)
  const click = async (text, scope) => act(async () => { assert.ok(button(text, scope), text); button(text, scope).click() })
  const render = async (ideas, key = 'plan', content = plan) => act(async () => root.render(createElement(PlanResult, { key, plan: content, sourceIdeas: ideas })))
  try {
    await t.test('来源未知不显示；取消和 Esc 不发送请求，焦点恢复', async () => {
      await render(undefined)
      assert.equal(button('删除这条灵感'), undefined)
      await render([source])
      const trigger = button('删除这条灵感')
      await act(async () => { trigger.focus(); trigger.click() })
      const dialog = document.querySelector('.idea-delete-dialog')
      assert.ok(dialog.hasAttribute('open'))
      assert.match(dialog.textContent, /原始灵感标题/)
      assert.match(dialog.textContent, /删除后无法恢复/)
      assert.equal(document.activeElement, button('取消'))
      await click('取消')
      assert.equal(document.querySelector('dialog'), null)
      assert.equal(document.activeElement, trigger)
      await click('删除这条灵感')
      await act(async () => document.querySelector('dialog').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
      assert.equal(document.querySelector('dialog'), null)
      assert.equal(requests.length, 0)
    })
    await t.test('失败不移除来源或正文，可以重试；延迟响应期间只发送一次删除', async () => {
      response = () => Response.json({ error: '暂时无法删除' }, { status: 500 })
      await click('删除这条灵感')
      await click('删除')
      assert.match(document.querySelector('[role="alert"]').textContent, /暂时无法删除/)
      assert.ok(button('删除这条灵感'))
      assert.match(document.querySelector('.plan-result').textContent, /保留的计划正文/)
      let resolve
      response = () => new Promise(done => { resolve = done })
      const count = requests.length
      await act(async () => { const confirm = button('删除'); confirm.click(); confirm.click() })
      assert.equal(requests.length, count + 1)
      assert.equal(button('正在删除…').disabled, true)
      assert.equal(button('取消').disabled, true)
      assert.equal(requests.at(-1).path, '/api/ideas/real-source-id/delete')
      assert.equal(requests.at(-1).options.method, 'POST')
      assert.deepEqual(JSON.parse(requests.at(-1).options.body), {})
      await act(async () => resolve(new Response(null, { status: 204 })))
      assert.equal(document.querySelector('dialog'), null)
      assert.equal(button('灵感已删除').disabled, true)
      assert.match(document.querySelector('.plan-result').textContent, /保留的计划正文/)
    })
    await t.test('重新加载的已删除状态不提供删除；多来源逐条删除，404 视为已删除', async () => {
      await render([{ ...source, deleted: true }], 'reloaded')
      assert.equal(button('灵感已删除').disabled, true)
      await render([source, second], 'collection')
      assert.equal(document.querySelectorAll('.plan-idea-action').length, 2)
      response = () => Response.json({ error: '未找到这条灵感。' }, { status: 404 })
      await click('删除这条灵感', document.querySelectorAll('.plan-idea-action')[1])
      assert.match(document.querySelector('dialog').textContent, /另一条灵感/)
      await click('删除')
      assert.equal(requests.at(-1).path, '/api/ideas/another-source-id/delete')
      assert.equal(document.querySelectorAll('.plan-idea-action')[0].querySelector('button').disabled, false)
      assert.equal(document.querySelectorAll('.plan-idea-action')[1].querySelector('button').textContent, '灵感已删除')
      response = () => new Response(null, { status: 204 })
      await act(async () => deleteIdea(source.id))
      assert.ok([...document.querySelectorAll('.plan-idea-action button')].every(button => button.disabled))
    })
    await t.test('概述弹窗中的计划使用自身来源，取消删除不会关闭计划', async () => {
      const overview = { ...plan, overview: [{ type: 'plan', label: '阅读助手计划', taskId: 'saved-task', entryId: 17 }] }
      response = (path, options) => options.method === 'GET'
        ? Response.json({ taskId: 'saved-task', entryId: 17, status: 'ready', plan, sourceIdeas: [source] })
        : new Response(null, { status: 204 })
      await render(undefined, 'overview', overview)
      await click('阅读助手计划')
      await click('删除这条灵感')
      assert.equal(document.querySelectorAll('dialog').length, 2)
      await act(async () => document.querySelector('.idea-delete-dialog').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
      assert.equal(document.querySelectorAll('dialog').length, 1)
      assert.match(document.querySelector('.plan-dialog').textContent, /保留的计划正文/)
      await click('删除这条灵感')
      await click('删除')
      assert.equal(requests.at(-1).path, '/api/ideas/real-source-id/delete')
      assert.equal(document.querySelectorAll('dialog').length, 1)
      assert.equal(button('灵感已删除').disabled, true)
      await click('关闭')
      assert.equal(document.querySelector('dialog'), null)
      assert.equal(document.body.style.overflow, '')
    })
    await t.test('View 输入愿望卡片直接删除普通愿望，取消和失败保留卡片；输出无入口且关联计划保留', async () => {
      const at = '2026-11-18T02:06:49Z'
      const wish = { entryId: 13, title: '我想买一个通勤包', deleted: false }
      const records = [
        { id: 'entry:13', kind: 'input', text: wish.title, entryId: 13, taskId: 'wish-13', createdAt: at, question: null, sourceWish: wish },
        { id: 'entry:14', kind: 'output', text: '现在有一小时', entryId: 14, taskId: null, createdAt: at, question: null },
        { id: 'entry:15', kind: 'input', text: '另一条愿望', entryId: 15, taskId: null, createdAt: at, question: null, sourceWish: { entryId: 15, title: '另一条愿望', deleted: false } },
      ]
      const run = { taskId: 'wish-13', entryId: 13, input: wish.title, createdAt: at, updatedAt: at, status: 'ready', stage: '准备完成', summary: '已生成通勤包计划' }
      let deleted = false, fail = true
      response = (path, options) => {
        if (path === '/api/view/user-records') return Response.json({ items: records.filter(item => !deleted || item.entryId !== 13), nextCursor: null })
        if (path === '/api/view/agent-runs') return Response.json({ items: [run], nextCursor: null })
        if (path === '/api/view/agent-runs/wish-13') return Response.json({ ...run, plan, sourceIdeas: [], sourceWish: { ...wish, deleted },
          question: null, message: '', progress: [], sources: [], answers: [], events: [], legacy: false })
        if (path === '/api/entries/13/delete' && options.method === 'POST') {
          if (fail) return Response.json({ error: '暂时删除失败' }, { status: 500 })
          deleted = true; return Response.json({ ideaIds: [] })
        }
        throw new Error('Unexpected API ' + path)
      }
      await act(async () => root.render(createElement(ViewPage, { onExpired: () => {}, onBack: () => {} })))
      const users = document.querySelector('[aria-labelledby="user-records-title"]')
      const agents = document.querySelector('[aria-labelledby="agent-records-title"]')
      assert.equal(users.querySelectorAll('.view-card').length, 3)
      assert.ok(button('删除这条愿望', users.querySelectorAll('.view-card')[0]))
      assert.equal(button('删除这条愿望', users.querySelectorAll('.view-card')[1]), undefined)
      const before = requests.filter(request => request.options.method === 'POST').length
      await click('删除这条愿望', users); await click('取消')
      assert.equal(requests.filter(request => request.options.method === 'POST').length, before)
      await click('查看关联任务', users)
      assert.match(agents.textContent, /保留的计划正文/)
      await click('删除这条愿望', users); await click('删除')
      assert.match(document.querySelector('.idea-delete-dialog [role="alert"]').textContent, /暂时删除失败/)
      assert.equal(users.querySelectorAll('.view-card').length, 3)
      fail = false; await click('删除')
      assert.equal(document.querySelector('dialog'), null)
      assert.equal(users.querySelectorAll('.view-card').length, 2)
      assert.ok(!users.textContent.includes('我想买一个通勤包'))
      assert.match(users.textContent, /现在有一小时/); assert.match(users.textContent, /另一条愿望/)
      assert.match(agents.textContent, /保留的计划正文/)
      assert.equal(button('愿望已删除', agents).disabled, true)
      await click('刷新用户记录')
      assert.equal(users.querySelectorAll('.view-card').length, 2)
    })
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = originalFetch
    await vite.close(); dom.window.close()
  }
})
