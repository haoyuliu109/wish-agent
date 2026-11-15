import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import express from 'express'
import { createApp } from './app.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const port = Number(process.env.PORT ?? 3001)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 需要是有效端口号。')
const service = createApp({
  dbPath: resolve(root, process.env.DB_PATH ?? 'data/wish-agent.sqlite'),
  allowedOrigins: process.env.APP_ORIGINS?.split(',').map(value => value.trim()).filter(Boolean),
})
const dist = resolve(root, 'dist')
if (existsSync(resolve(dist, 'index.html'))) service.app.use(express.static(dist))
const server = service.app.listen(port, '127.0.0.1', () => {
  console.log('Wish Agent 后端：http://127.0.0.1:' + port)
})
server.on('error', (error) => {
  service.close()
  console.error('后端启动失败：' + error.message)
  process.exitCode = 1
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => { server.close(() => { service.close(); process.exit(0) }) })
}
