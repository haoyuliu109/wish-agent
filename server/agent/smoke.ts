import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { agentConfig } from './contracts.ts'
import { createDeepExecutor } from './runtime.ts'
import { emptyProfile, type AgentPlan, type Source } from '../../shared/types.ts'

const config = agentConfig()
if (!config) {
  console.error('尚未配置真实服务。请在 .env 填写 AGENT_BASE_URL、AGENT_MODEL、AGENT_API_KEY、TAVILY_API_KEY，再运行 npm run agent:smoke。')
  process.exitCode = 2
} else {
  const directory = mkdtempSync(join(tmpdir(), 'wish-agent-smoke-'))
  const executor = createDeepExecutor(config, join(directory, 'checkpoints.sqlite'))
  const goals = [
    '我零基础想学 Python，在 Windows 电脑上做文件整理工具，每天一小时，先准备两周的大纲、初步计划、真实材料和首次练习。',
    '我想在中国购买一台预算 5000 元以内的相机，用于旅行拍照，偏好轻便；请查候选、对比公开参数与价格来源，不购买。',
    '我想两周后在上海办一场十人的线下读书会，预算 1000 元；请准备流程、预算草案、物料清单和邀请文案，不实际联系任何人。',
  ]
  try {
    for (const [index, wish] of goals.entries()) {
      const sources: Source[] = []
      let plan: AgentPlan | null = null
      let model = 0
      let web = 0
      try {
        const result = await executor.run({ taskId: 'smoke-' + index, wish, profile: emptyProfile(), reply: null, plan, sources, usage: { model, web } }, event => {
          if (event.source) sources.push(event.source)
          if (event.plan) plan = event.plan
          if (event.consume === 'model') model++
          if (event.consume === 'web') web++
        }, AbortSignal.timeout(config.timeoutMs))
        console.log(JSON.stringify({ scenario: index + 1, status: result.status, modelCalls: model, webCalls: web,
          ...(result.status === 'ready' ? { plan: result.plan } : { question: result.question, partialPlan: plan }) }, null, 2))
        if (result.status !== 'ready') process.exitCode = 1
      } catch {
        console.error('场景 ' + (index + 1) + ' 未通过。检查服务可用性、工具调用兼容性和用量限制；不输出密钥或原始服务错误。')
        process.exitCode = 1
      }
    }
  } finally { await executor.close!(); rmSync(directory, { recursive: true, force: true }) }
}
