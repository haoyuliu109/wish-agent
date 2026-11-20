import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { createApp } from '../server/app.ts'

test('归档接口：创建和重名校验、范围隔离、移动、改名、跨重启持久化及删除集合保留灵感', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'wish-archive-'))
  const dbPath = join(directory, 'test.sqlite')
  let close, base
  async function start() {
    const service = createApp({ dbPath, rateLimitMax: 100 })
    const server = service.app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    base = 'http://127.0.0.1:' + server.address().port + '/api'
    close = async () => { await new Promise(resolve => server.close(resolve)); await service.close() }
  }
  async function request(path, cookie, body, method = body === undefined ? 'GET' : 'POST') {
    const response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: response.status, data: response.status === 204 ? null : await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] }
  }
  try {
    await start()
    const credentials = { username: 'archive-test', password: 'archive test password' }
    let cookie = (await request('/auth/register', undefined, credentials)).cookie
    const other = (await request('/auth/register', undefined, { username: 'archive-other', password: 'archive test password' })).cookie
    const created = await request('/idea-collections', cookie, { name: ' 阅读工具 ' })
    assert.equal(created.status, 201)
    const collection = created.data.collection
    assert.equal(collection.name, '阅读工具')
    assert.equal((await request('/idea-collections', cookie, { name: '阅读工具' })).status, 409)
    assert.equal((await request('/idea-collections', cookie, { name: '  ' })).status, 400)
    const saved = await request('/ideas', cookie, { title: '阅读助手', content: '根据文章生成问题', tags: ['阅读'] })
    assert.equal(saved.status, 201)
    const idea = saved.data.idea
    assert.ok((await request('/ideas', cookie)).data.ideas.some(item => item.id === idea.id))
    assert.equal((await request('/ideas/' + idea.id + '/move', cookie, { collectionId: collection.id })).status, 204)
    assert.equal((await request('/ideas', cookie)).data.ideas.length, 0)
    const scoped = (await request('/ideas?collectionId=' + collection.id, cookie)).data
    assert.deepEqual(scoped.ideas.map(item => item.id), [idea.id])
    assert.ok(scoped.collections.some(item => item.id === collection.id))
    assert.deepEqual((await request('/ideas?collectionId=' + collection.id, other)).data.ideas, [])
    assert.equal((await request('/ideas/' + idea.id + '/move', other, { collectionId: null })).status, 404)
    assert.equal((await request('/idea-collections/' + collection.id, cookie, { name: '旧接口改名' }, 'PATCH')).status, 200)
    const updatePath = '/idea-collections/' + collection.id + '/update'
    assert.equal((await request(updatePath, undefined, { name: '未登录' })).status, 401)
    assert.equal((await request(updatePath, other, { name: '越权' })).status, 404)
    assert.equal((await request(updatePath, cookie, { name: ' ' })).status, 400)
    const renamed = await request(updatePath, cookie, { name: '阅读项目', description: '通过兼容入口更新' })
    assert.equal(renamed.status, 200)
    assert.equal(renamed.data.collection.description, '通过兼容入口更新')
    await close(); close = null
    await start()
    cookie = (await request('/auth/login', undefined, credentials)).cookie
    const restored = (await request('/ideas?collectionId=' + collection.id, cookie)).data
    assert.deepEqual(restored.ideas.map(item => item.id), [idea.id])
    assert.equal(restored.collections.find(item => item.id === collection.id).name, '阅读项目')
    const deletePath = '/idea-collections/' + collection.id + '/delete'
    assert.equal((await request(deletePath, undefined, {})).status, 401)
    assert.equal((await request(deletePath, other, {})).status, 404)
    assert.equal((await request(deletePath, cookie, {})).status, 204)
    const legacy = (await request('/idea-collections', cookie, { name: '旧删除接口' })).data.collection
    assert.equal((await request('/idea-collections/' + legacy.id, cookie, {}, 'DELETE')).status, 204)
    const unfiled = (await request('/ideas', cookie)).data
    assert.ok(unfiled.ideas.some(item => item.id === idea.id && item.collectionId === null))
    assert.ok(!unfiled.collections.some(item => item.id === collection.id))
  } finally {
    if (close) await close()
    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep))
    rmSync(directory, { recursive: true, force: true })
  }
})
