import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AgentError, agentConfig, agentFailure } from './contracts.ts'
import { createDeepExecutor } from './runtime.ts'
import { emptyProfile, type AgentPlan, type Source } from '../../shared/types.ts'

const config = agentConfig()
const goals = [
  { id: 'learning', wish: '我零基础想学 Python，在 Windows 电脑上做文件整理工具，每天一小时，先准备两周的大纲、初步计划、真实材料和首次练习。' },
  { id: 'shopping', wish: '我想在中国购买一台预算 5000 元以内的相机，用于旅行拍照，偏好轻便；请查候选、对比公开参数与价格来源，不购买。' },
  { id: 'event', wish: '我想两周后在上海办一场十人的线下读书会，预算 1000 元；请准备流程、预算草案、物料清单和邀请文案，不实际联系任何人。' },
]
const args = process.argv.slice(2)
const selection = args.length === 0 ? 'all' : args.length === 2 && args[0] === '--scenario' ? args[1] : ''
if (!['all', ...goals.map(goal => goal.id)].includes(selection)) {
  console.error('用法：npm run agent:smoke -- --scenario learning|shopping|event|all')
  process.exitCode = 2
} else if (!config) {
  console.error('尚未配置真实服务。请在 .env 填写 AGENT_BASE_URL、AGENT_MODEL、AGENT_API_KEY；仅启用联网时需要 TAVILY_API_KEY。')
  process.exitCode = 2
} else {
  const directory = mkdtempSync(join(tmpdir(), 'wish-agent-smoke-'))
  const executor = createDeepExecutor(config, join(directory, 'checkpoints.sqlite'))
  try {
    for (const goal of goals.filter(goal => selection === 'all' || goal.id === selection)) {
      const sources: Source[] = []
      let plan: AgentPlan | null = null
      let stage = '开始验证'
      let model = 0
      let web = 0
      const startedAt = Date.now()
      const signal = AbortSignal.timeout(config.timeoutMs)
      const summary = () => ({ scenario: goal.id, stage, modelCalls: model, webCalls: web,
        sourceCount: new Set(sources.map(source => source.url)).size, hasBody: !!plan?.body, elapsedMs: Date.now() - startedAt })
      try {
        const result = await executor.run({ taskId: goal.id, wish: goal.wish, profile: emptyProfile(), reply: null, plan, sources, usage: { model, web } }, event => {
          if (event.source) sources.push(event.source)
          if (event.plan) plan = event.plan
          if (event.consume === 'model') model++
          if (event.consume === 'web') web++
          if (event.stage && event.stage !== stage) {
            stage = event.stage
            console.log(JSON.stringify({ ...summary(), status: 'running' }))
          }
        }, signal)
        if (config.maxWebCalls > 0 && result.status === 'ready' && (!web || !result.plan.sources.length)) {
          throw new AgentError('真实调研验收缺少实际联网或有效引用来源。', 'invalid_source')
        }
        if (config.maxWebCalls === 0 && web) throw new AgentError('禁用联网时仍出现联网调用。', 'forbidden_tool')
        console.log(JSON.stringify({ ...summary(), status: result.status,
          ...(result.status === 'ready' ? { plan: result.plan } : { question: result.question, partialPlan: plan }) }, null, 2))
        if (result.status !== 'ready') process.exitCode = 1
      } catch (error) {
        console.error(JSON.stringify({ ...summary(), status: 'failed', ...agentFailure(error, signal) }))
        process.exitCode = 1
      }
    }
  } finally { await executor.close!(); rmSync(directory, { recursive: true, force: true }) }
}
