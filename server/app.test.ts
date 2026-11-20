import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createApp } from './app.ts'
import { type User, type Entry } from '../shared/types.ts'

async function fixture(options: Partial<Parameters<typeof createApp>[0]> = {}) {
  const service = createApp({ dbPath: ':memory:', rateLimitMax: 100, ...options })
  const server = service.app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing test server address')
  return {
    async request(path: string, method = 'GET', body?: unknown, cookie?: string, origin = 'http://127.0.0.1:5173', extraHeaders: Record<string, string> = {}) {
      const response = await fetch('http://127.0.0.1:' + address.port + '/api' + path, {
        method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), Origin: origin, ...(cookie ? { Cookie: cookie } : {}), ...extraHeaders },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const data = (response.status === 204 ? {} : await response.json()) as { user: User; entry: Entry; entries: Entry[]; error?: string }
      return { status: response.status, data, cookie: response.headers.get('set-cookie')?.split(';')[0], setCookie: response.headers.get('set-cookie') }
    },
    async close() { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); await service.close() },
  }
}
const signup = (username = 'Alice', profile?: unknown) => ({ username, password: 'correct horse 123', profile })

test('注册、用户名规范化、可选画像与输入校验', async () => {
  const f = await fixture()
  try {
    const registered = await f.request('/auth/register', 'POST', signup(' Alice '))
    assert.equal(registered.status, 201)
    assert.equal(registered.data.user.username, 'Alice')
    assert.deepEqual(registered.data.user.profile, { occupation: '', skills: '', interests: '', goals: '', preferences: '' })
    assert.equal('password_hash' in registered.data.user, false)
    assert.match(registered.setCookie!, /HttpOnly/)
    assert.match(registered.setCookie!, /SameSite=Strict/i)
    assert.doesNotMatch(registered.setCookie!, /; Secure(?:;|$)/i)
    assert.match(registered.setCookie!, /Max-Age=604800/)
    assert.equal((await f.request('/auth/me', 'GET', undefined, registered.cookie)).data.user.id, registered.data.user.id)
    assert.equal((await f.request('/auth/register', 'POST', signup('alice'))).status, 409)
    assert.equal((await f.request('/auth/register', 'POST', { username: 'ab', password: '12345678' })).status, 400)
    assert.equal((await f.request('/auth/register', 'POST', { username: 'valid', password: 'short' })).status, 400)
    assert.equal((await f.request('/auth/register', 'POST', signup('valid', { interests: 'x'.repeat(1001) }))).status, 400)
  } finally { await f.close() }
})

test('登录、错误密码、退出失效与会话到期', async () => {
  let time = Date.now()
  const f = await fixture({ now: () => time })
  try {
    const first = await f.request('/auth/register', 'POST', signup())
    assert.equal((await f.request('/auth/login', 'POST', { username: 'Alice', password: 'wrong password' })).status, 401)
    assert.equal((await f.request('/auth/login', 'POST', { username: 'missing', password: 'wrong password' })).status, 401)
    assert.equal((await f.request('/auth/me')).status, 401)
    const login = await f.request('/auth/login', 'POST', { username: ' ALICE ', password: signup().password }, first.cookie)
    assert.equal(login.status, 200)
    assert.equal((await f.request('/auth/me', 'GET', undefined, first.cookie)).status, 401)
    assert.equal((await f.request('/auth/logout', 'POST', {}, login.cookie)).status, 204)
    assert.equal((await f.request('/entries', 'GET', undefined, login.cookie)).status, 401)
    const next = await f.request('/auth/login', 'POST', { username: 'Alice', password: signup().password })
    time += 7 * 24 * 60 * 60 * 1000 + 1
    assert.equal((await f.request('/auth/me', 'GET', undefined, next.cookie)).status, 401)
    assert.equal((await f.request('/profile', 'PATCH', { goals: 'expired' }, next.cookie)).status, 401)
    assert.equal((await f.request('/entries', 'POST', { mode: 'input', text: 'expired' }, next.cookie)).status, 401)
    assert.equal((await f.request('/entries/1/plan', 'GET', undefined, next.cookie)).status, 401)
  } finally { await f.close() }
})

test('两个账号的画像、愿望和情境隔离，服务端确定归属', async () => {
  const f = await fixture()
  try {
    const alice = await f.request('/auth/register', 'POST', signup('Alice', { interests: 'Python' }))
    const bob = await f.request('/auth/register', 'POST', signup('Bob', { interests: '摄影' }))
    const first = await f.request('/entries', 'POST', { mode: 'input', text: ' 学 Python ', userId: bob.data.user.id }, alice.cookie)
    const second = await f.request('/entries', 'POST', { mode: 'output', text: '我有一个小时' }, alice.cookie)
    assert.equal(first.status, 201)
    assert.equal(first.data.entry.text, '学 Python')
    assert.ok(Number.isInteger(first.data.entry.id))
    assert.ok(!Number.isNaN(Date.parse(first.data.entry.createdAt)))
    const list = await f.request('/entries', 'GET', undefined, alice.cookie)
    assert.deepEqual(list.data.entries.map((entry: { id: number }) => entry.id), [second.data.entry.id, first.data.entry.id])
    assert.deepEqual((await f.request('/entries', 'GET', undefined, bob.cookie)).data.entries, [])
    assert.equal((await f.request('/profile', 'PATCH', { goals: '做文件整理工具', userId: bob.data.user.id }, alice.cookie)).status, 200)
    assert.equal((await f.request('/auth/me', 'GET', undefined, alice.cookie)).data.user.profile.goals, '做文件整理工具')
    assert.equal((await f.request('/auth/me', 'GET', undefined, bob.cookie)).data.user.profile.goals, '')
    assert.equal((await f.request('/auth/me', 'GET', undefined, bob.cookie)).data.user.profile.interests, '摄影')
    assert.equal((await f.request('/entries', 'POST', { mode: 'input', text: '  ' }, alice.cookie)).status, 400)
    assert.equal((await f.request('/entries', 'POST', { mode: 'other', text: 'text' }, alice.cookie)).status, 400)
    assert.equal((await f.request('/entries', 'POST', { mode: 'input', text: 'x'.repeat(2001) }, alice.cookie)).status, 400)
    assert.equal((await f.request('/entries', 'POST', { mode: 'input', text: 'not logged in' })).status, 401)
  } finally { await f.close() }
})

test('计划预留接口仅允许读取自己的输入愿望，返回待接入且不改动记录', async () => {
  const f = await fixture()
  try {
    const alice = await f.request('/auth/register', 'POST', signup('Alice'))
    const bob = await f.request('/auth/register', 'POST', signup('Bob'))
    const wish = await f.request('/entries', 'POST', { mode: 'input', text: '学 Python' }, alice.cookie)
    const context = await f.request('/entries', 'POST', { mode: 'output', text: '一小时空闲' }, alice.cookie)
    const path = '/entries/' + wish.data.entry.id + '/plan'
    const response = await f.request(path, 'GET', undefined, alice.cookie)
    assert.equal(response.status, 200)
    assert.equal('status' in response.data && response.data.status, 'not_connected')
    assert.equal('plan' in response.data && response.data.plan, null)
    assert.equal((await f.request(path, 'GET', undefined, bob.cookie)).status, 404)
    assert.equal((await f.request(path)).status, 401)
    assert.equal((await f.request('/entries/' + context.data.entry.id + '/plan', 'GET', undefined, alice.cookie)).status, 200)
    assert.equal((await f.request('/entries/99999/plan', 'GET', undefined, alice.cookie)).status, 404)
    assert.equal((await f.request('/entries/invalid/plan', 'GET', undefined, alice.cookie)).status, 400)
    assert.equal((await f.request('/entries', 'GET', undefined, alice.cookie)).data.entries.length, 2)
  } finally { await f.close() }
})

test('磁盘数据库在服务关闭并重新创建后保留账号、会话、画像与记录', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'wish-agent-test-'))
  const dbPath = join(directory, 'test.sqlite')
  let f = await fixture({ dbPath })
  try {
    const registered = await f.request('/auth/register', 'POST', signup('persist', { occupation: '学生', goals: '学 Python' }))
    await f.request('/entries', 'POST', { mode: 'input', text: '保存的愿望' }, registered.cookie)
    await f.request('/entries', 'POST', { mode: 'output', text: '保存的情境' }, registered.cookie)
    await f.request('/profile', 'PATCH', { goals: '完成文件整理工具' }, registered.cookie)
    await f.close()
    f = await fixture({ dbPath })
    assert.equal((await f.request('/auth/me', 'GET', undefined, registered.cookie)).data.user.profile.occupation, '学生')
    assert.equal((await f.request('/auth/me', 'GET', undefined, registered.cookie)).data.user.profile.goals, '完成文件整理工具')
    assert.equal((await f.request('/entries', 'GET', undefined, registered.cookie)).data.entries.length, 2)
    const loggedIn = await f.request('/auth/login', 'POST', { username: 'PERSIST', password: signup().password })
    assert.equal(loggedIn.status, 200)
    const db = new DatabaseSync(dbPath, { readOnly: true })
    try {
      const row = db.prepare('SELECT password_hash, salt FROM users').get()!
      assert.notEqual(row.password_hash, signup().password)
      assert.equal((row.password_hash as string).length, 128)
      assert.equal((row.salt as string).length, 32)
      const hashes = db.prepare('SELECT token_hash FROM sessions').all()
      const rawToken = loggedIn.cookie!.slice(loggedIn.cookie!.indexOf('=') + 1)
      assert.ok(hashes.every(row => row.token_hash !== rawToken))
    } finally { db.close() }
  } finally {
    await f.close()
    for (const suffix of ['', '-wal', '-shm']) rmSync(dbPath + suffix, { force: true })
    rmdirSync(directory)
  }
})

test('写请求来源、限流和参数化查询', async () => {
  const f = await fixture({ rateLimitMax: 2 })
  try {
    assert.equal((await f.request('/auth/register', 'POST', signup(), undefined, 'https://untrusted.example')).status, 403)
    for (const path of ['/me/profile/update', '/idea-collections/example/update', '/idea-edges/example/update',
      '/me/profile/delete', '/idea-collections/example/delete', '/ideas/example/delete', '/entries/1/delete']) {
      assert.equal((await f.request(path, 'POST', {}, undefined, 'https://untrusted.example')).status, 403)
    }
    const sqlLikeName = "a' OR 1=1--"
    const first = await f.request('/auth/register', 'POST', signup(sqlLikeName))
    assert.equal(first.status, 201)
    assert.equal((await f.request('/auth/login', 'POST', { username: 'other', password: signup().password })).status, 401)
    assert.equal((await f.request('/auth/login', 'POST', { username: sqlLikeName, password: signup().password })).status, 429)
    assert.equal((await f.request('/entries', 'GET', undefined, first.cookie)).status, 200)
  } finally { await f.close() }
})

test('线上来源白名单与 HTTPS 会话在注册、登录、退出时一致生效', async () => {
  const origin = 'https://wish-agent.example'
  const f = await fixture({ allowedOrigins: [origin], secureCookies: true })
  try {
    assert.equal((await f.request('/health')).status, 200)
    assert.equal((await f.request('/auth/register', 'POST', signup('blocked'))).status, 403)
    assert.equal((await f.request('/auth/register', 'POST', signup('blocked'), undefined, 'https://untrusted.example')).status, 403)
    const registered = await f.request('/auth/register', 'POST', signup('cloud-user'), undefined, origin)
    assert.equal(registered.status, 201)
    assert.match(registered.setCookie!, /; Secure(?:;|$)/i)
    const loggedIn = await f.request('/auth/login', 'POST', signup('cloud-user'), registered.cookie, origin)
    assert.equal(loggedIn.status, 200)
    assert.match(loggedIn.setCookie!, /; Secure(?:;|$)/i)
    assert.equal((await f.request('/auth/me', 'GET', undefined, loggedIn.cookie, origin)).status, 200)
    const loggedOut = await f.request('/auth/logout', 'POST', {}, loggedIn.cookie, origin)
    assert.equal(loggedOut.status, 204)
    assert.match(loggedOut.setCookie!, /; Secure(?:;|$)/i)
    assert.equal((await f.request('/auth/me', 'GET', undefined, loggedIn.cookie, origin)).status, 401)
  } finally { await f.close() }
})

test('明确配置前置代理后按转发的客户端 IP 分别限流，默认不信任转发头', async () => {
  const proxied = await fixture({ trustProxyHops: 1, rateLimitMax: 1 })
  const local = await fixture({ rateLimitMax: 1 })
  try {
    const register = (f: typeof proxied, username: string, ip: string) => f.request(
      '/auth/register', 'POST', signup(username), undefined, undefined, { 'X-Forwarded-For': ip },
    )
    assert.equal((await register(proxied, 'proxy-one', '192.0.2.1')).status, 201)
    assert.equal((await register(proxied, 'proxy-two', '192.0.2.2')).status, 201)
    assert.equal((await register(proxied, 'proxy-three', '192.0.2.1')).status, 429)
    assert.equal((await register(local, 'local-one', '192.0.2.3')).status, 201)
    assert.equal((await register(local, 'local-two', '192.0.2.4')).status, 429)
  } finally { await proxied.close(); await local.close() }
})
