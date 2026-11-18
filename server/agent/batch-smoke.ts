import assert from 'node:assert/strict'
import { writeFileSync, mkdirSync } from 'node:fs'
import { agentConfig, modelConfig, agentFailure, recognitionTimeoutMs } from './contracts.ts'
import { createWishRecognizer } from './recognition.ts'
import { createDeepExecutor } from './runtime.ts'
import { emptyProfile, type AgentPlan } from '../../shared/types.ts'

const config = modelConfig()
const records: Record<string, unknown>[] = []
const full = !process.argv.includes('--recognition-only')
const workflowOnly = process.argv.includes('--workflow-only')
let currentScenario = 'recognition'
if (!config) {
  console.error('识别模型尚未配置；未调用服务。')
  process.exitCode = 2
} else {
  const recognitionWaitMs = recognitionTimeoutMs()
  const recognizer = createWishRecognizer(config, { timeoutMs: recognitionWaitMs })
  const cases = [
    { id: 'paragraph', text: '我想学Python做文件整理工具，预算为零；还想买一个500元以内的通勤包。', count: 2 },
    { id: 'numbered', text: '1. 学会做三道家常菜\n2. 周末去杭州旅行，预算2000元', count: 2 },
    { id: 'shared', text: '每天各一小时，学英语和练吉他。', count: 2 },
    { id: 'single', text: '学 Python，做一个自动整理文件的小工具。', count: 1 },
    { id: 'empty', text: '你好，今天天气很好。', count: 0 },
    { id: 'over-limit', text: Array.from({ length: 31 }, (_, i) => `${i + 1}. 我想阅读《测试书${i + 1}》并分别做读书笔记`).join('\n'), count: 31 },
  ]
  try {
    for (const scenario of workflowOnly ? [] : cases) {
      currentScenario = scenario.id
      const started = Date.now()
      const wishes = await recognizer.recognize(scenario.text, AbortSignal.timeout(recognitionWaitMs))
      assert.equal(wishes.length, scenario.count, scenario.id)
      if (scenario.id === 'shared') assert.ok(wishes.every(wish => /一小时|1\s*小时|60\s*分钟/.test(wish)))
      if (scenario.id === 'paragraph') {
        assert.match(wishes[0]!, /Python/i)
        assert.match(wishes[0]!, /整理/)
        assert.match(wishes[1]!, /500/)
      }
      const row = { scenario: scenario.id, status: 'passed', wishes, elapsedMs: Date.now() - started }
      records.push(row)
      console.log(JSON.stringify(row))
    }
    if (full) {
      const runtimeConfig = agentConfig()
      if (!runtimeConfig) throw new Error('完整验收需要模型配置；仅启用联网时需要搜索密钥。')
      const executor = createDeepExecutor(runtimeConfig, ':memory:')
      try {
        currentScenario = 'workflow-recognition'
        const wishes = await recognizer.recognize('我想整理电脑下载文件夹，只分类不删除；还想每周读一本书，每天30分钟。这两件事都只需简短计划，不需要联网。', AbortSignal.timeout(recognitionWaitMs))
        assert.equal(wishes.length, 2)
        const saved: { entryId: number; text: string; status: string; plan: AgentPlan | null; savedTaskId: string }[] = []
        for (const [index, wish] of wishes.entries()) {
          currentScenario = 'background-' + index
          const result = await executor.run({ taskId: 'batch-smoke-' + index, wish, background: true, profile: emptyProfile(), reply: null,
            plan: null, sources: [], usage: { model: 0, web: 0 } }, event => {
            if (event.stage) console.log(JSON.stringify({ scenario: 'background-' + index, stage: event.stage }))
          }, AbortSignal.timeout(runtimeConfig.timeoutMs))
          assert.equal(result.status, 'ready')
          saved.push({ entryId: index + 1, text: wish, status: result.status, plan: result.status === 'ready' ? result.plan : null, savedTaskId: 'batch-smoke-' + index })
          records.push({ scenario: 'background-' + index, status: result.status, plan: saved.at(-1)!.plan })
        }
        currentScenario = 'output'
        const output = await executor.run({ taskId: 'batch-smoke-output', wish: '把整理下载文件夹的计划调出来，我现在有20分钟。',
          profile: emptyProfile(), reply: null, plan: null, sources: [], usage: { model: 0, web: 0 }, situation: { totalWishes: 2, wishes: [] },
          wishMemory: { search: () => ({ wishes: saved.map(({ plan: _plan, ...wish }) => wish), nextCursor: null }),
            read(entryId) { const wish = saved.find(item => item.entryId === entryId); if (!wish) throw new Error('not owned'); return wish } },
        }, event => { if (event.stage) console.log(JSON.stringify({ scenario: 'output', stage: event.stage })) }, AbortSignal.timeout(runtimeConfig.timeoutMs))
        assert.equal(output.status, 'ready')
        assert.ok(output.status === 'ready' && output.plan.relatedEntries?.some(item => item.entryId === 1))
        assert.ok(output.status === 'ready' && output.plan.overview?.some(part => part.type === 'plan' && part.taskId === saved[0]!.savedTaskId))
        records.push({ scenario: 'output', status: output.status, plan: output.status === 'ready' ? output.plan : null })
      } finally { await executor.close!() }
    }
  } catch (error) {
    const failure = { scenario: currentScenario, status: 'failed', ...agentFailure(error) }
    records.push(failure)
    console.error(JSON.stringify(failure))
    process.exitCode = 1
  } finally {
    mkdirSync('.tools', { recursive: true })
    writeFileSync(workflowOnly ? '.tools/batch-workflow-smoke-result.json' : '.tools/batch-smoke-result.json', JSON.stringify({ date: '2026-11-17', full, records }, null, 2))
  }
}
