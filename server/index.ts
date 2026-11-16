import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import express from 'express'
import { createApp } from './app.ts'
import { agentConfig } from './agent/contracts.ts'
import { createDeepExecutor } from './agent/runtime.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const port = Number(process.env.PORT ?? 3001)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 需要是有效端口号。')
const config = agentConfig()
const service = createApp({
  dbPath: resolve(root, process.env.DB_PATH ?? 'data/wish-agent.sqlite'),
  allowedOrigins: process.env.APP_ORIGINS?.split(',').map(value => value.trim()).filter(Boolean),
  agent: config ? createDeepExecutor(config, resolve(root, process.env.AGENT_CHECKPOINT_PATH ?? 'data/agent-checkpoints.sqlite')) : undefined,
  agentLimits: config ?? undefined,
})
const dist = resolve(root, 'dist')
if (existsSync(resolve(dist, 'index.html'))) service.app.use(express.static(dist))
const server = service.app.listen(port, '127.0.0.1', () => {
  console.log('Wish Agent 后端：http://127.0.0.1:' + port)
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
