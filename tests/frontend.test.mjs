import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { createServer } from 'vite'

test('注册、画像、保存等待与失败重试、草稿隔离、账号切换和会话过期', async (t) => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://127.0.0.1:5173' })
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' })
  const { default: App } = await vite.ssrLoadModule('/src/App.tsx')
  const originalFetch = globalThis.fetch
  const blank = { occupation: '', interests: '', goals: '', preferences: '' }
  let currentUser = null
  let users = []
  let records = {}
  let saveHook = null
  let registrationBody
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  globalThis.fetch = async (path, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : {}
    if (path === '/api/auth/me') return currentUser ? json({ user: currentUser }) : json({ error: '请先登录。' }, 401)
    if (path === '/api/auth/register') {
      registrationBody = body
      currentUser = { id: users.length + 1, username: body.username, profile: { ...blank, ...body.profile } }
      users.push(currentUser)
      records[currentUser.id] = []
      return json({ user: currentUser }, 201)
    }
    if (path === '/api/auth/login') {
      currentUser = users.find(user => user.username === body.username)
      return currentUser ? json({ user: currentUser }) : json({ error: '账号或密码不正确。' }, 401)
    }
    if (path === '/api/auth/logout') { currentUser = null; return new Response(null, { status: 204 }) }
    if (!currentUser) return json({ error: '登录已过期。' }, 401)
    if (path === '/api/profile') {
      currentUser.profile = { ...currentUser.profile, ...body }
      return json({ user: currentUser })
    }
    if (path === '/api/entries' && options.method === 'POST') {
      if (saveHook) return saveHook()
      const entry = { id: records[currentUser.id].length + 1, ...body, createdAt: new Date().toISOString() }
      records[currentUser.id].unshift(entry)
      return json({ entry }, 201)
    }
    if (path === '/api/entries') return json({ entries: [...records[currentUser.id]] })
    throw new Error('Unexpected endpoint: ' + path)
  }
  let root = createRoot(document.getElementById('root'))
  const findButton = text => [...document.querySelectorAll('button')].find(button => button.textContent.trim().includes(text))
  const click = async text => { assert.ok(findButton(text), 'Missing button: ' + text); await act(async () => findButton(text).click()) }
  const fill = async (selector, value) => {
    const element = document.querySelector(selector)
    assert.ok(element, 'Missing field: ' + selector)
    const prototype = element.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
    await act(async () => {
      Object.getOwnPropertyDescriptor(prototype, 'value').set.call(element, value)
      element.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
  }
  try {
    await act(async () => root.render(createElement(App)))
    await t.test('注册提交账号密码与四个可选画像字段，成功后进入收集箱', async () => {
      await fill('#auth-username', 'Alice')
      await fill('#auth-password', 'test password')
      await fill('#register-occupation', '学生')
      await click('注册并开始')
      assert.equal(registrationBody.profile.occupation, '学生')
      assert.equal(registrationBody.profile.goals, '')
      assert.match(document.querySelector('.account-name').textContent, /Alice/)
      assert.ok(document.querySelector('#wish-message'))
    })
    await t.test('独立草稿、等待状态、保存失败不清空、重试成功才清空', async () => {
      await click('我想零基础学 Python')
      await click('输出')
      await click('我现在有一个小时空闲')
      await click('输入')
      assert.match(document.querySelector('#wish-message').value, /Python/)
      let rejectSave
      saveHook = () => new Promise((_, reject) => { rejectSave = reject })
      await click('记下愿望')
      assert.equal(document.querySelector('#wish-message').disabled, true)
      assert.equal(findButton('正在保存').disabled, true)
      await act(async () => rejectSave(new Error('offline')))
      assert.match(document.querySelector('#wish-message').value, /Python/)
      assert.equal(document.querySelectorAll('.entries li').length, 0)
      assert.match(document.querySelector('[role="alert"]').textContent, /无法连接/)
      saveHook = null
      await click('记下愿望')
      assert.equal(document.querySelector('#wish-message').value, '')
      assert.equal(document.querySelectorAll('.entries li').length, 1)
      await click('输出')
      assert.match(document.querySelector('#wish-message').value, /一个小时/)
      await fill('#wish-message', '   ')
      assert.equal(findButton('保存当前情境').disabled, true)
      await fill('#wish-message', '<img src=x onerror="alert(1)">\n第二行')
      await click('保存当前情境')
      assert.deepEqual(records[1].map(entry => entry.id), [2, 1])
      assert.equal(document.querySelectorAll('.entries li').length, 2)
      assert.equal(document.querySelectorAll('.entries img').length, 0)
      assert.match(document.querySelector('.entries li p').textContent, /第二行/)
    })
    await t.test('修改画像后重新打开显示新内容，重新挂载读取历史', async () => {
      await click('个人画像')
      await fill('#edit-goals', '做文件整理工具')
      await click('保存画像')
      await click('个人画像')
      assert.equal(document.querySelector('#edit-goals').value, '做文件整理工具')
      await click('取消')
      await act(async () => root.unmount())
      root = createRoot(document.getElementById('root'))
      await act(async () => root.render(createElement(App)))
      assert.equal(document.querySelectorAll('.entries li').length, 2)
    })
    await t.test('退出后移除历史与草稿，新账号不显示旧账号内容', async () => {
      await click('我想零基础学 Python')
      await click('退出登录')
      assert.equal(document.querySelector('.entries'), null)
      assert.equal(document.querySelector('#wish-message'), null)
      await fill('#auth-username', 'Bob')
      await fill('#auth-password', 'test password')
      await click('注册并开始')
      assert.equal(document.querySelectorAll('.entries li').length, 0)
      assert.equal(document.querySelector('#wish-message').value, '')
      await click('输出')
      assert.equal(document.querySelector('#wish-message').value, '')
    })
    await t.test('会话过期返回登录界面，清除当前账号数据', async () => {
      await click('我现在有一个小时空闲')
      currentUser = null
      await click('保存当前情境')
      assert.ok(document.querySelector('#auth-username'))
      assert.equal(document.querySelector('.entries'), null)
      assert.match(document.querySelector('[role="status"]').textContent, /登录已过期/)
    })
  } finally {
    await act(async () => root.unmount())
    await vite.close()
    globalThis.fetch = originalFetch
    dom.window.close()
  }
})
