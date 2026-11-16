import { type AgentPlanResponse } from '../shared/types.ts'

export type PlanState = {
  entryId: number
  loading: boolean
  result: AgentPlanResponse | null
  error: string
}

export function AgentPlanPanel({ state, onRefresh }: { state: PlanState; onRefresh: () => void }) {
  const result = state.result
  const label = state.loading ? '读取中' : state.error ? '暂不可用'
    : result?.status === 'ready' ? '已安排' : result?.status === 'pending' ? '安排中'
    : result?.status === 'failed' ? '暂未生成' : '待接入'

  return <section className="agent-plan" aria-labelledby="agent-plan-title" aria-busy={state.loading}>
    <div className="plan-heading"><h2 id="agent-plan-title">Agent 的计划安排</h2><span className="plan-state">{label}</span></div>
    {state.loading ? <p className="plan-description" role="status">正在读取计划安排…</p>
      : state.error ? <><p className="error-message" role="alert">愿望已保存，计划暂时无法加载。{state.error}</p>
        <button type="button" className="text-button" onClick={onRefresh}>重试加载计划</button></>
      : result?.status === 'ready' ? <><p className="plan-title">{result.plan.title}</p>
        <ol className="plan-steps">{result.plan.steps.map((step, index) => <li key={index}>{step}</li>)}</ol></>
      : result?.status === 'pending' ? <><p className="plan-description" role="status">Agent 正在安排，稍后可更新查看。</p>
        <button type="button" className="text-button" onClick={onRefresh}>更新计划</button></>
      : result?.status === 'failed' ? <><p className="error-message" role="alert">{result.message}</p>
        <button type="button" className="text-button" onClick={onRefresh}>重试加载计划</button></>
      : <p className="plan-description">愿望已保存。Agent 接入后，会在这里展示具体的计划安排。</p>}
  </section>
}
