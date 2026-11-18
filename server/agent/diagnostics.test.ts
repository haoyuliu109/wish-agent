import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { agentFailure, type AgentConfig } from './contracts.ts'
import { createDeepExecutor } from './runtime.ts'
import { emptyProfile } from '../../shared/types.ts'

test('真实验收支持场景选择；参数错误和未配置均不调用服务或暴露密钥', () => {
  const env = { ...process.env, AGENT_BASE_URL: 'https://example.org/v1', AGENT_MODEL: 'test-model',
    AGENT_API_KEY: 'private-model-key', TAVILY_API_KEY: 'private-search-key' }
  const invalid = spawnSync(process.execPath, ['server/agent/smoke.ts', '--scenario', 'unknown'], { env, encoding: 'utf8' })
  assert.equal(invalid.status, 2)
  assert.match(invalid.stderr, /learning\|shopping\|event\|all/)
  const missing = spawnSync(process.execPath, ['server/agent/smoke.ts', '--scenario', 'shopping'], {
    env: { ...env, AGENT_API_KEY: '' }, encoding: 'utf8' })
  assert.equal(missing.status, 2)
  assert.match(missing.stderr, /尚未配置真实服务/)
  assert.ok(![invalid.stdout, invalid.stderr, missing.stdout, missing.stderr].join('').includes('private-'))
})

test('模型服务错误输出安全分类，不携带原始响应；关闭服务后不遗留连接', async t => {
  const logs: unknown[][] = []
  t.mock.method(console, 'error', (...args: unknown[]) => { logs.push(args) })
  let calls = 0
  const server = createServer(async (req, res) => {
    for await (const _chunk of req) { /* Drain the request before responding. */ }
    calls++
    res.writeHead(401, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'private-model-key private-search-key', type: 'invalid_api_key' } }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing test address')
  const config: AgentConfig = { baseURL: 'http://127.0.0.1:' + address.port + '/v1', model: 'test-model', apiKey: 'private-model-key',
    tavilyKey: 'private-search-key', timeoutMs: 180000, maxModelCalls: 12, maxWebCalls: 8, concurrency: 1 }
  const executor = createDeepExecutor(config, ':memory:')
  try {
    await assert.rejects(executor.run({ taskId: 'failed-model', wish: '准备计划', profile: emptyProfile(), reply: null, plan: null,
      sources: [], usage: { model: 0, web: 0 } }, () => {}, AbortSignal.timeout(10000)), error => {
      const summary = agentFailure(error)
      assert.equal(summary.code, 'model_request')
      assert.ok(!JSON.stringify(summary).includes('private-'))
      return true
    })
    assert.equal(calls, 1)
    assert.equal(logs.length, 1)
    assert.match(JSON.stringify(logs), /401/)
    assert.ok(!JSON.stringify(logs).includes('private-'))
  } finally { await executor.close!(); await new Promise<void>(resolve => server.close(() => resolve())) }
})
