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
  const blank = { occupation: '', skills: '', interests: '', goals: '', preferences: '' }
  let currentUser = null
  let users = []
  let records = {}
  const batches = {}
  const batchRequests = []
  let saveHook = null
  let planHook = null
  let actionHook = null
  let viewHook = null
  const actions = []
  const planCalls = []
  let historyReads = 0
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
      batches[currentUser.id] = []
      return json({ user: currentUser }, 201)
    }
    if (path === '/api/auth/login') {
      currentUser = users.find(user => user.username === body.username)
      return currentUser ? json({ user: currentUser }) : json({ error: '账号或密码不正确。' }, 401)
    }
    if (path === '/api/auth/logout') { currentUser = null; return new Response(null, { status: 204 }) }
    if (!currentUser) return json({ error: '登录已过期。' }, 401)
    if (path === '/api/wish-batches' && options.method === 'POST') {
      batchRequests.push(body)
      if (saveHook) return saveHook()
      let batch = batches[currentUser.id].find(item => item.requestId === body.requestId)
      if (!batch) {
        const entries = body.text.split('；').map(text => ({ id: records[currentUser.id].length + 1,
          mode: 'input', text, createdAt: new Date().toISOString() })).map((entry, index) => ({ ...entry, id: entry.id + index }))
        records[currentUser.id].unshift(...entries)
        batch = { id: 'batch-' + (batches[currentUser.id].length + 1), ...body, entries, status: 'ready', steps: { save: 'done', split: 'done', plan: 'done', profile: 'done' }, processing: false, memoryError: '', error: '', createdAt: new Date().toISOString() }
        batches[currentUser.id].unshift(batch)
      }
      return json({ batch }, 202)
    }
    if (path === '/api/wish-batches') return json({ batches: [...batches[currentUser.id]], nextCursor: null })
    if (path.startsWith('/api/view/')) return viewHook ? viewHook(path) : json({ items: [], nextCursor: null })
    if (path === '/api/me/profile/delete' && options.method === 'POST') {
      currentUser.profile = { ...blank }
      return new Response(null, { status: 204 })
    }
    if (path === '/api/me/profile' || path === '/api/me/profile/update') {
      assert.notEqual(options.method, 'PATCH')
      if (options.method === 'POST') currentUser.profile = { ...currentUser.profile, ...body.profile }
      return json({ profile: currentUser.profile, revision: 1, fields: Object.fromEntries(Object.keys(blank).map(field => [field,
        { id: field, version: 1, source: 'manual', updatedAt: '2026-11-17T00:00:00Z' }])) })
    }
    if (path === '/api/entries' && options.method === 'POST') {
      if (saveHook) return saveHook()
      const entry = { id: records[currentUser.id].length + 1, ...body, createdAt: new Date().toISOString() }
      records[currentUser.id].unshift(entry)
      return json({ entry }, 201)
    }
    if (/^\/api\/entries\/\d+\/plan\/(run|reply|cancel)$/.test(path)) {
      actions.push({ path, body })
      return actionHook ? actionHook(path, body) : json({ error: '尚未配置' }, 503)
    }
    if (/^\/api\/entries\/\d+\/plan$/.test(path)) {
      const entryId = Number(path.split('/')[3])
      planCalls.push(entryId)
      return planHook ? planHook(entryId) : json({ entryId, status: 'not_connected', plan: null })
    }
    if (path === '/api/entries') { historyReads++; return json({ entries: [...records[currentUser.id]] }) }
    throw new Error('Unexpected endpoint: ' + path)
  }
  let root = createRoot(document.getElementById('root'))
  const findButton = text => [...document.querySelectorAll('button')].find(button => button.textContent.trim().includes(text))
  const click = async text => {
    assert.ok(findButton(text), 'Missing button: ' + text)
    await act(async () => { findButton(text).click(); if (['记下愿望', '获取行动建议'].includes(text)) await new Promise(resolve => setTimeout(resolve, 700)) })
  }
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
    await t.test('注册提交账号密码与五个可选画像字段，成功后进入收集箱', async () => {
      await fill('#auth-username', 'Alice')
      await fill('#auth-password', 'test password')
      await fill('#register-occupation', '学生')
      await fill('#register-skills', 'Python')
      await click('注册并开始')
      assert.equal(registrationBody.profile.occupation, '学生')
      assert.equal(registrationBody.profile.skills, 'Python')
      assert.ok(!findButton('个人记忆'))
      assert.equal(registrationBody.profile.goals, '')
      assert.equal(document.querySelector('.account-name'), null)
      assert.ok(document.querySelector('#wish-message'))
      assert.equal(document.querySelector('.agent-plan'), null)
      assert.equal(document.querySelector('.entries'), null)
      assert.equal(historyReads, 1)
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
      assert.equal(findButton('等待中').disabled, true)
      await act(async () => rejectSave(new Error('offline')))
      assert.match(document.querySelector('#wish-message').value, /Python/)
      assert.equal(records[1].length, 0)
      assert.equal(document.querySelector('.agent-plan'), null)
      assert.equal(planCalls.length, 0)
      assert.match(document.querySelector('.wish-batch').textContent, /愿望保存失败/)
      saveHook = null
      await act(async () => findButton('记下愿望').click())
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
      assert.ok(findButton('已保存'))
      assert.equal(document.querySelector('#wish-message').value, '')
      assert.equal(records[1].length, 2)
      assert.equal(batchRequests[0].requestId, batchRequests[1].requestId)
      assert.match(document.querySelector('.wish-batches').textContent, /愿望已保存.*Agent 已拆分.*Agent 已生成计划.*Agent 已处理画像/s)
      assert.equal(document.querySelector('.plan-title'), null)
      assert.equal(document.querySelector('.agent-plan'), null)
      assert.deepEqual(planCalls, [])
      await click('输出')
      assert.equal(document.querySelector('.agent-plan'), null)
      assert.match(document.querySelector('#wish-message').value, /一个小时/)
      await fill('#wish-message', '   ')
      assert.equal(findButton('获取行动建议').disabled, true)
      await fill('#wish-message', '<img src=x onerror="alert(1)">\n第二行')
      await click('获取行动建议')
      assert.deepEqual(records[1].map(entry => entry.id), [3, 1, 2])
      assert.equal(document.querySelector('.entries'), null)
      assert.ok(document.querySelector('.agent-plan'))
      assert.match(records[1][0].text, /第二行/)
      assert.deepEqual(planCalls, [3])
      assert.equal(historyReads, 1)
    })
    await t.test('计划加载失败可单独重试，成功渲染计划且不执行 HTML', async () => {
      planHook = () => Promise.reject(new Error('plan offline'))
      await fill('#wish-message', '计划接口失败也要保存愿望')
      await click('获取行动建议')
      const count = records[1].length
      assert.equal(document.querySelector('#wish-message').value, '')
      assert.match(document.querySelector('.agent-plan [role="alert"]').textContent, /记录已保存，状态暂时无法加载/)
      planHook = entryId => json({ entryId, status: 'ready', plan: {
        title: '先做一个小任务', steps: ['准备材料', '<img src=x onerror="alert(1)">\n完成第一步'],
      } })
      await click('重试读取状态')
      assert.equal(records[1].length, count)
      assert.match(document.querySelector('.plan-state').textContent, /准备完成/)
      assert.match(document.querySelector('.plan-title').textContent, /先做一个小任务/)
      assert.equal(document.querySelectorAll('.plan-steps li').length, 2)
      assert.equal(document.querySelectorAll('.agent-plan img').length, 0)
      planHook = null
    })
    await t.test('连续提交时仅展示最新愿望的计划，忽略较早返回的结果', async () => {
      let delayed
      planHook = entryId => new Promise(resolve => { delayed = { entryId, resolve } })
      await fill('#wish-message', '第一条慢请求')
      await click('获取行动建议')
      assert.match(document.querySelector('.plan-state').textContent, /读取状态/)
      assert.equal(document.querySelector('#wish-message').disabled, false)
      planHook = entryId => json({ entryId, status: 'ready', plan: { title: '最新愿望计划', steps: ['做最新的一步'] } })
      await fill('#wish-message', '第二条快请求')
      await click('获取行动建议')
      assert.match(document.querySelector('.plan-state').textContent, /准备完成/)
      await act(async () => delayed.resolve(json({ entryId: delayed.entryId, status: 'failed', message: '过期错误', plan: { title: '旧计划', steps: ['旧步骤'] } })))
      assert.match(document.querySelector('.plan-state').textContent, /准备完成/)
      assert.ok(!document.querySelector('.agent-plan').textContent.includes('过期错误'))
      planHook = null
    })
    await t.test('执行中自动轮询，成果保留，切换模式停止轮询', async () => {
      await click('输出')
      let reads = 0
      planHook = entryId => json({ entryId, taskId: 'poll-task', status: ++reads === 1 ? 'running' : 'ready', stage: '正在准备', progress: ['检索中间资料'], sources: [{ title: '中间资料', url: 'https://example.org/source' }], plan: {
        title: '已经保存的准备', steps: ['实际行动'], understanding: '准备活动', completed: [],
        body: '安全的正文', sources: [], assumptions: [], nextAction: '确定时间',
      } })
      await fill('#wish-message', '自动轮询的愿望')
      await click('获取行动建议')
      assert.equal(document.querySelector('.plan-state').textContent, '计划生成中…')
      assert.equal(document.querySelector('.plan-result'), null)
      assert.equal(document.querySelector('.plan-progress'), null)
      assert.equal(document.querySelector('.plan-sources'), null)
      assert.equal(document.querySelector('.plan-actions'), null)
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 2100)) })
      assert.equal(reads, 2)
      assert.match(document.querySelector('.plan-state').textContent, /准备完成/)
      planHook = () => Promise.reject(new Error('offline'))
      await click('更新状态')
      assert.match(document.querySelector('.plan-title').textContent, /已经保存的准备/)
      assert.match(document.querySelector('.agent-plan [role="alert"]').textContent, /无法加载/)
      reads = 0
      const outputId = Number(document.querySelector('#saved-situation').value)
      planHook = entryId => { if (entryId !== outputId) return json({ entryId, status: 'not_connected', plan: null }); reads++; return json({ entryId, status: 'running', stage: '准备中', plan: null, progress: [] }) }
      await click('重试读取状态')
      assert.equal(reads, 1)
      await click('输入')
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 2100)) })
      assert.equal(reads, 1)
      planHook = null
      await click('输入')
    })
    await t.test('输出缺失条件仍交付带假设的计划，无补充回答框，安全展示正文', async () => {
      const readyPlan = { title: '完整成果', understanding: '准备活动', steps: ['确定时间'], completed: ['准备了邀请文案'],
        body: '# 邀请文案\n<script>alert(1)</script>\n<img src=x onerror="alert(1)">\n[危险](javascript:alert%281%29)\n[资料](https://example.org/guide)',
        sources: [{ title: '公开资料', url: 'https://example.org/guide' }], assumptions: ['暂按十人活动安排'], nextAction: '选择时间' }
      planHook = entryId => json({ entryId, taskId: 'autonomous-task', status: 'ready', stage: '准备完成', plan: readyPlan, question: null, progress: [] })
      await click('输出')
      await fill('#wish-message', '条件不完整的活动愿望')
      await click('获取行动建议')
      assert.equal(document.querySelector('#agent-reply'), null)
      assert.match(document.querySelector('.plan-title').textContent, /完整成果/)
      assert.match(document.querySelector('.agent-plan').textContent, /暂按十人/)
      assert.equal(document.querySelectorAll('.agent-plan script, .agent-plan img').length, 0)
      assert.ok([...document.querySelectorAll('.agent-plan a')].every(link => link.href.startsWith('https://')))
      planHook = entryId => json({ entryId, taskId: 'legacy-question', status: 'waiting_user', question: { id: 'q1', text: '几人？' }, plan: readyPlan })
      await click('更新状态')
      assert.equal(document.querySelector('#agent-reply'), null)
      assert.ok(!document.querySelector('.agent-plan').textContent.includes('几人？'))
      planHook = null
    })
    await t.test('失败后区分阶段正文、仅有来源和没有成果，安全展示独立来源', async () => {
      const source = { title: '已检索资料', url: 'https://example.org/retained' }
      for (const scenario of ['body', 'sources', 'empty']) {
        planHook = entryId => json({ entryId, taskId: 'failed-task', status: 'failed', stage: '准备中断', message: '达到上限', progress: [],
          sources: scenario === 'empty' ? [] : [source, { title: '危险链接', url: 'javascript:alert(1)' }],
          plan: scenario === 'body' ? { title: '阶段草稿', steps: ['待确认'], body: '已经整理的正文', sources: [] } : null })
        await click('更新状态')
        const text = document.querySelector('.agent-plan').textContent
        assert.match(text, scenario === 'body' ? /已保存的阶段成果/ : scenario === 'sources' ? /已查到资料，尚未生成正文/ : /本次尚无已保存的正文或资料来源/)
        if (scenario !== 'empty') {
          assert.match(text, /已检索资料/)
          assert.ok([...document.querySelectorAll('.agent-plan a')].every(link => link.href.startsWith('https://')))
        }
      }
      planHook = null
      await click('输入')
    })
    await t.test('修改画像后重新打开显示新内容，刷新恢复历史愿望与任务', async () => {
      await click('个人画像')
      await fill('#edit-goals', '做文件整理工具')
      await click('保存画像')
      assert.ok(document.querySelector('#edit-goals'))
      await click('关闭画像')
      await click('个人画像')
      assert.equal(document.querySelector('#edit-goals').value, '做文件整理工具')
      await click('关闭画像')
      await act(async () => root.unmount())
      root = createRoot(document.getElementById('root'))
      await act(async () => root.render(createElement(App)))
      assert.ok(records[1].length > 0)
      assert.equal(document.querySelector('.entries'), null)
      assert.equal(document.querySelector('.agent-plan'), null)
      assert.match(document.querySelector('.wish-batches').textContent, /愿望已保存.*Agent 已拆分.*Agent 已生成计划.*Agent 已处理画像/s)
      await click('输出')
      assert.ok(document.querySelector('.agent-plan'))
      assert.ok(document.querySelector('#saved-situation'))
      await click('输入')
      assert.equal(historyReads, 2)
    })
    await t.test('View 同页两区、独立分页与重试、关联定位、轮询停止和返回草稿', async () => {
      const at = new Date().toISOString()
      const run = (taskId, status = 'ready') => ({ taskId, entryId: 1, input: '准备读书会', createdAt: at, updatedAt: at, status, stage: '调研资料', summary: '整理了流程' })
      const details = (taskId, status = 'ready') => ({ ...run(taskId, status), plan: null, question: null, message: '', progress: [], sources: [], answers: [], legacy: false,
        events: [{ id: 1, kind: 'progress', createdAt: at, data: { note: '实际处理摘要' } }] })
      let failUsers = true
      let failDetail = true
      let linkedReads = 0
      const paths = []
      viewHook = path => {
        paths.push(path)
        if (path === '/api/view/user-records') {
          if (failUsers) { failUsers = false; throw new Error('offline') }
          return json({ items: [
            { id: 'u1', kind: 'input', text: '准备读书会', entryId: 1, taskId: 'outside-page', createdAt: at, question: null },
            { id: 'u2', kind: 'output', text: '现在有一小时', entryId: 2, taskId: null, createdAt: at, question: null },
            { id: 'u3', kind: 'answer', text: '十人', entryId: 1, taskId: 'outside-page', createdAt: at, question: '几人？' },
          ], nextCursor: 'users-next' })
        }
        if (path === '/api/view/user-records?cursor=users-next') return json({ items: [{ id: 'u4', kind: 'input', text: '旧愿望', entryId: 3, taskId: null, createdAt: at, question: null }], nextCursor: null })
        if (path === '/api/view/agent-runs') return json({ items: [run('first-page')], nextCursor: 'agents-next' })
        if (path === '/api/view/agent-runs?cursor=agents-next') return json({ items: [run('old-task')], nextCursor: null })
        if (path === '/api/view/agent-runs/outside-page') {
          if (failDetail) { failDetail = false; throw new Error('offline') }
          return json(details('outside-page', ++linkedReads === 1 ? 'running' : 'ready'))
        }
        if (path.startsWith('/api/view/agent-runs/')) return json(details(path.split('/').at(-1)))
        throw new Error('Unexpected View endpoint: ' + path)
      }
      await fill('#wish-message', '返回后仍在的草稿')
      await click('view')
      assert.equal(window.location.hash, '#/view')
      assert.equal(document.querySelector('#wish-message').closest('[hidden]') !== null, true)
      assert.equal(document.querySelectorAll('.view-columns > section').length, 2)
      assert.equal(document.querySelectorAll('.view-page [role="tab"]').length, 0)
      assert.match(document.querySelector('.view-page [role="alert"]').textContent, /无法连接/)
      await click('重试读取记录')
      assert.match(document.querySelector('.view-page').textContent, /输入愿望.*输出情境.*补充回答/s)
      const userSection = document.querySelector('[aria-labelledby="user-records-title"]')
      const agentSection = document.querySelector('[aria-labelledby="agent-records-title"]')
      await act(async () => userSection.querySelectorAll('summary')[1].click())
      assert.match(userSection.textContent, /尚未产生 Agent 输出/)
      await act(async () => [...userSection.querySelectorAll('button')].find(button => button.textContent === '加载更多').click())
      assert.equal(userSection.querySelectorAll('.view-card').length, 4)
      assert.equal(agentSection.querySelectorAll('.view-card').length, 1)
      await act(async () => [...agentSection.querySelectorAll('button')].find(button => button.textContent === '加载更多').click())
      assert.equal(agentSection.querySelectorAll('.view-card').length, 2)
      await click('查看关联任务')
      assert.equal(window.location.hash, '#/view')
      assert.ok(agentSection.querySelector('.view-card--focused'))
      await click('重试任务详情')
      assert.match(agentSection.querySelector('.view-card--focused').textContent, /实际处理摘要/)
      assert.equal(linkedReads, 1)
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 2100)) })
      assert.equal(linkedReads, 2)
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 2100)) })
      assert.equal(linkedReads, 2)
      await click('刷新用户记录')
      assert.equal(userSection.querySelectorAll('.view-card').length, 3)
      await click('返回主页')
      assert.equal(document.querySelector('.view-page'), null)
      assert.equal(document.querySelector('#wish-message').value, '返回后仍在的草稿')
      assert.equal(document.querySelector('#wish-message').closest('[hidden]'), null)
      assert.ok(paths.includes('/api/view/agent-runs?cursor=agents-next'))
      viewHook = null
    })
    await t.test('退出后移除历史与草稿，新账号不显示旧账号内容', async () => {
      await click('我想零基础学 Python')
      await click('记下愿望')
      assert.equal(document.querySelector('.agent-plan'), null)
      assert.ok(document.querySelector('.wish-batch'))
      await fill('#wish-message', '上一账号未提交的草稿')
      await click('view')
      assert.ok(document.querySelector('.view-page'))
      await click('退出登录')
      assert.equal(document.querySelector('.view-page'), null)
      assert.equal(document.querySelector('.entries'), null)
      assert.equal(document.querySelector('.agent-plan'), null)
      assert.equal(document.querySelector('#wish-message'), null)
      await fill('#auth-username', 'Bob')
      await fill('#auth-password', 'test password')
      await click('注册并开始')
      assert.equal(document.querySelectorAll('.entries li').length, 0)
      assert.equal(document.querySelector('.agent-plan'), null)
      assert.equal(document.querySelector('#wish-message').value, '')
      await click('输出')
      assert.equal(document.querySelector('#wish-message').value, '')
    })
    await t.test('会话过期返回登录界面，清除当前账号数据', async () => {
      await click('我现在有一个小时空闲')
      currentUser = null
      await click('获取行动建议')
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

test('批次四步状态包含画像处理，输入面板不展开计划正文', async () => {
  const dom = new JSDOM('<!doctype html><div id="status-root"></div>', { url: 'http://127.0.0.1:5173' })
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' })
  const { WishBatches } = await vite.ssrLoadModule('/src/WishBatches.tsx')
  const { AgentPlanPanel } = await vite.ssrLoadModule('/src/AgentPlanPanel.tsx')
  const root = createRoot(document.getElementById('status-root'))
  try {
    const render = async props => act(async () => root.render(createElement(WishBatches, { batch: null, saving: false, failed: false, loading: false, ...props })))
    await render({ saving: true })
    assert.equal(document.querySelectorAll('[data-step]').length, 4)
    assert.match(document.querySelector('[data-step="save"]').textContent, /正在保存/)
    const batch = { id: 'status-batch', processing: true, steps: { save: 'done', split: 'done', plan: 'pending', profile: 'running' } }
    await render({ batch })
    assert.match(document.querySelector('[data-step="profile"]').textContent, /正在处理画像/)
    await render({ batch: { ...batch, processing: false, steps: { ...batch.steps, plan: 'done', profile: 'done' } } })
    assert.match(document.querySelector('[data-step="plan"]').textContent, /已生成计划/)
    assert.match(document.querySelector('[data-step="profile"]').textContent, /已处理画像/)
    await render({ batch: { ...batch, processing: false, steps: { ...batch.steps, plan: 'done', profile: 'failed' } } })
    assert.match(document.querySelector('[data-step="profile"]').textContent, /画像失败/)
    assert.match(document.querySelector('[data-step="plan"]').textContent, /已生成计划/)
    await act(async () => root.render(createElement(AgentPlanPanel, { state: { entryId: 1, loading: false, error: '', result: {
      status: 'ready', sources: [], progress: [], plan: { title: '后台详细计划', body: '这段正文不能在输入页展开', steps: ['第一步'] },
    } }, busy: false, actionError: '', onAction: async () => {}, onRefresh: () => {} })))
    assert.match(document.querySelector('.plan-state').textContent, /计划已完善并储存/)
    assert.equal(document.querySelector('.plan-result'), null)
    assert.ok(!document.body.textContent.includes('后台详细计划'))
  } finally { await act(async () => root.unmount()); await vite.close(); dom.window.close() }
})
