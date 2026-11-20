import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { createServer } from 'vite'

test('统一画像：五字段、元信息、保存停留、冲突保留草稿、刷新确认、清空及账号隔离', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://127.0.0.1:5173' })
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' })
  const { ProfileEditor } = await vite.ssrLoadModule('/src/ProfileEditor.tsx')
  const { AgentPlanPanel, PlanResult } = await vite.ssrLoadModule('/src/AgentPlanPanel.tsx')
  const originalFetch = globalThis.fetch
  const blank = { occupation: '', skills: '', interests: '', goals: '', preferences: '' }
  let profile = { ...blank, skills: '熟悉 Python', preferences: '简'.repeat(1200) }
  let revision = 1
  const fields = Object.fromEntries(Object.keys(blank).map(field => [field, {
    id: field, version: 1, updatedAt: '2026-11-17T00:00:00Z', source: field === 'skills' ? 'automatic' : 'manual',
  }]))
  const snapshot = () => ({ profile: { ...profile }, revision, fields })
  let reads = 0, deletes = 0, saved = 0, closed = 0, expiredCalls = 0
  let conflict = false, expired = false, offline = false
  const user = { id: 1, username: 'Alice', profile: { ...blank } }
  globalThis.fetch = async (url, options) => {
    assert.equal(url, options.method === 'GET' ? '/api/me/profile' : (url.endsWith('/delete') ? '/api/me/profile/delete' : '/api/me/profile/update'))
    assert.notEqual(options.method, 'PATCH', '画像保存应兼容魔搭入口')
    assert.notEqual(options.method, 'DELETE', '画像清空应兼容魔搭入口')
    if (expired) return Response.json({ error: '请先登录。' }, { status: 401 })
    if (offline) throw new Error('offline')
    if (options.method === 'GET') { reads++; return Response.json(snapshot()) }
    if (url.endsWith('/update') && options.method === 'POST') {
      const body = JSON.parse(options.body)
      assert.equal(body.revision, revision)
      assert.deepEqual(Object.keys(body.profile), ['skills'])
      if (conflict) return Response.json({ error: '画像已更新，你的编辑尚未保存。请刷新画像后再修改。' }, { status: 409 })
      profile = { ...profile, ...body.profile }; revision++
      fields.skills = { ...fields.skills, version: fields.skills.version + 1, source: 'manual' }
      return Response.json(snapshot())
    }
    assert.equal(options.method, 'POST')
    deletes++; profile = { ...blank }; revision++
    return new Response(null, { status: 204 })
  }
  const root = createRoot(document.getElementById('root'))
  const button = text => [...document.querySelectorAll('button')].find(item => item.textContent === text)
  const click = async text => { assert.ok(button(text), 'Missing: ' + text); await act(async () => button(text).click()) }
  const fill = async (key, value) => {
    await act(async () => {
      const input = document.querySelector('#edit-' + key)
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(input, value)
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
  }
  const render = async (value = user) => {
    await act(async () => root.render(createElement(ProfileEditor, { key: value.id, user: value,
      onClose() { closed++ }, onExpired() { expiredCalls++ }, onSaved(updated) { saved++; assert.deepEqual(updated.profile, profile) } })))
  }
  try {
    await render()
    assert.equal(document.querySelectorAll('textarea').length, 5)
    assert.equal(document.querySelector('#edit-skills').value, '熟悉 Python')
    assert.match(document.body.textContent, /自动整理/); assert.match(document.body.textContent, /手动修改/)
    assert.equal(document.querySelector('#edit-preferences').maxLength, 1200)
    await fill('skills', '精通 Python'); await click('保存画像')
    assert.equal(saved, 1); assert.equal(closed, 0)
    assert.equal(document.querySelector('#edit-skills').value, '精通 Python')
    assert.match(document.body.textContent, /画像已保存/)
    conflict = true
    await fill('skills', '冲突草稿'); await click('保存画像')
    assert.equal(document.querySelector('#edit-skills').value, '冲突草稿')
    assert.match(document.querySelector('[role="alert"]').textContent, /尚未保存/)
    assert.equal(button('保存画像').disabled, true)
    await click('刷新画像')
    assert.equal(reads, 1); await click('保留编辑')
    assert.equal(document.querySelector('#edit-skills').value, '冲突草稿')
    conflict = false
    await click('刷新画像'); await click('确认刷新')
    assert.equal(reads, 2); assert.equal(document.querySelector('#edit-skills').value, '精通 Python')
    await fill('skills', '离线草稿'); offline = true; await click('保存画像')
    assert.equal(document.querySelector('#edit-skills').value, '离线草稿')
    assert.match(document.querySelector('[role="alert"]').textContent, /无法连接/)
    offline = false
    await click('清空全部画像'); assert.equal(deletes, 0)
    await click('保留编辑'); assert.equal(deletes, 0)
    await click('清空全部画像'); await click('确认清空')
    assert.equal(deletes, 1); assert.equal(saved, 2)
    assert.ok([...document.querySelectorAll('textarea')].every(input => input.value === ''))
    await fill('skills', 'Alice未保存的草稿')
    await render({ id: 2, username: 'Bob', profile: { ...blank } })
    assert.equal(document.querySelector('#edit-skills').value, '')
    await click('关闭画像'); assert.equal(closed, 1)
    expired = true; await click('刷新画像'); assert.equal(expiredCalls, 1)
    const plan = { title: '计划', understanding: '', completed: [], steps: ['开始'], body: '', sources: [], assumptions: [], nextAction: '' }
    await act(async () => root.render(createElement(PlanResult, { plan })))
    assert.doesNotMatch(document.body.textContent, /本次参考/)
    await act(async () => root.render(createElement(PlanResult, { plan: { ...plan, memoryReferences: [{ id: 'a', version: 1, content: '<script>熟悉 Python</script>' }] } })))
    assert.match(document.body.textContent, /本次参考/); assert.equal(document.querySelector('script'), null)
    await act(async () => root.render(createElement(PlanResult, { plan: { ...plan, overview: [{ type: 'text', text: '先从小工具开始。' }],
      memoryReferences: [{ id: 'a', version: 1, content: '熟悉 Python' }] } })))
    assert.match(document.body.textContent, /本次参考/); assert.match(document.body.textContent, /先从小工具开始/)
    await act(async () => root.render(createElement(AgentPlanPanel, { state: { loading: false, error: '', entryId: 1,
      result: { status: 'ready', plan, memory: { load: 'failed', save: 'failed' }, progress: [], sources: [] } },
      onRefresh() {}, async onAction() {}, busy: false, actionError: '' })))
    assert.match(document.body.textContent, /本次未加载个人画像/); assert.match(document.body.textContent, /本次画像未更新/)
  } finally {
    await act(async () => root.unmount())
    globalThis.fetch = originalFetch
    await vite.close(); dom.window.close()
  }
})
