import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import express from 'express'
import { createApp } from './app.ts'
import { agentConfig, modelConfig, recognitionTimeoutMs } from './agent/contracts.ts'
import { createDeepExecutor } from './agent/runtime.ts'
import { createWishRecognizer } from './agent/recognition.ts'
import { createMemoryExtractor } from './agent/memory.ts'
import { defaultProfileTimeoutMs } from './agent/profile.ts'
import { createIdeaAnalyzer } from './ideas.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const port = Number(process.env.PORT ?? 3001)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 需要是有效端口号。')
const host = process.env.HOST ?? '127.0.0.1'
const secureCookies = process.env.COOKIE_SECURE ?? 'false'
if (!['true', 'false'].includes(secureCookies)) throw new Error('COOKIE_SECURE 需要为 true 或 false。')
const trustProxyHops = Number(process.env.TRUST_PROXY_HOPS ?? 0)
if (!Number.isInteger(trustProxyHops) || trustProxyHops < 0) throw new Error('TRUST_PROXY_HOPS 需要是非负整数。')
const config = agentConfig()
const recognitionConfig = modelConfig()
const recognitionWaitMs = recognitionTimeoutMs()
const profileTimeoutMs = Number(process.env.PROFILE_TIMEOUT_MS ?? defaultProfileTimeoutMs)
if (!Number.isInteger(profileTimeoutMs) || profileTimeoutMs < 1000 || profileTimeoutMs > 180000) throw new Error('PROFILE_TIMEOUT_MS 需要是 1000–180000 毫秒的整数。')
const service = createApp({
  dbPath: resolve(root, process.env.DB_PATH ?? 'data/wish-agent.sqlite'),
  allowedOrigins: process.env.APP_ORIGINS?.split(',').map(value => value.trim()).filter(Boolean),
  secureCookies: secureCookies === 'true',
  trustProxyHops,
  agent: config ? createDeepExecutor(config, resolve(root, process.env.AGENT_CHECKPOINT_PATH ?? 'data/agent-checkpoints.sqlite')) : undefined,
  agentLimits: config ?? undefined,
  recognizer: recognitionConfig ? createWishRecognizer(recognitionConfig, { timeoutMs: recognitionWaitMs }) : undefined,
  recognitionTimeoutMs: recognitionWaitMs,
  ideaAnalyzer: recognitionConfig ? createIdeaAnalyzer(recognitionConfig) : undefined,
  memoryExtractor: recognitionConfig ? createMemoryExtractor(recognitionConfig, { timeoutMs: profileTimeoutMs }) : undefined,
  memoryTimeoutMs: profileTimeoutMs,
})
const dist = resolve(root, 'dist')
if (existsSync(resolve(dist, 'index.html'))) service.app.use(express.static(dist))
const server = service.app.listen(port, host, () => {
  console.log('Wish Agent 后端：http://' + host + ':' + port)
})
server.on('error', async (error) => {
  await service.close()
  console.error('后端启动失败：' + error.message)
  process.exitCode = 1
})
let shuttingDown = false
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => {
  if (shuttingDown) return
  shuttingDown = true
  server.close(() => { void service.close().then(() => { process.exitCode = 0 }) })
})
