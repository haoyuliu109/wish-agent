import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'

test('前端接口等待60秒，超时与调用方取消都能结束请求', async t => {
  const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' })
  const { api } = await vite.ssrLoadModule('/src/api.ts')
  const originalFetch = globalThis.fetch
  const nativeTimeout = AbortSignal.timeout.bind(AbortSignal)
  const limits = []
  t.mock.method(AbortSignal, 'timeout', milliseconds => {
    limits.push(milliseconds)
    return nativeTimeout(30)
  })
  let requestSignal
  globalThis.fetch = async (_path, options) => {
    requestSignal = options.signal
    return new Promise((_resolve, reject) => {
      requestSignal.addEventListener('abort', () => reject(requestSignal.reason), { once: true })
      if (requestSignal.aborted) reject(requestSignal.reason)
    })
  }
  // AbortSignal.timeout uses an unref timer, so keep this isolated test alive.
  const keepAlive = setInterval(() => {}, 1000)
  try {
    await assert.rejects(api('/test'), /无法连接服务/)
    assert.equal(requestSignal.aborted, true)
    const controller = new AbortController()
    const cancelled = api('/test', { signal: controller.signal })
    controller.abort(new Error('cancel'))
    await assert.rejects(cancelled, /无法连接服务/)
    assert.equal(requestSignal.aborted, true)
    assert.deepEqual(limits, [60000, 60000])
  } finally { clearInterval(keepAlive); globalThis.fetch = originalFetch; await vite.close() }
})
