import Markdown from 'react-markdown'
import type { AgentPlan, AgentPlanResponse, PlanIdeaSource, PlanWishSource } from '../shared/types.ts'
import { agentStatusLabels, preparationLabels, safeLink } from './agentPresentation.ts'
import { PlanOverview } from './PlanOverview.tsx'
import { PlanIdeaActions } from './PlanIdeaActions.tsx'

export type PlanState = {
  entryId: number
  loading: boolean
  result: AgentPlanResponse | null
  error: string
}
export function AgentPlanPanel({ state, onRefresh, onAction, busy, actionError, showResult = false }: {
  state: PlanState
  onRefresh: () => void
  onAction: (action: 'run' | 'reply' | 'cancel', text?: string) => Promise<void>
  busy: boolean
  actionError: string
  showResult?: boolean
}) {
  const result = state.result
  if (showResult && result && ['queued', 'running'].includes(result.status)) {
    return <section className="agent-plan" aria-label="当前情境的行动计划" aria-busy="true">
      <p className="plan-state" role="status">计划生成中…</p>
      {state.error && <><p className="error-message" role="alert">状态暂时无法加载。{state.error}</p>
        <button type="button" className="text-button" onClick={onRefresh}>重试读取状态</button></>}
      {actionError && <p role="alert" className="error-message">{actionError}</p>}
    </section>
  }
  const plan = result?.plan
  const interrupted = result && ['failed', 'cancelled'].includes(result.status)
  const remainingSources = (result?.sources ?? []).filter(source => !plan?.sources?.some(item => item.url === source.url))
  const active = result && ['queued', 'running', 'waiting_user'].includes(result.status)
  const label = state.loading && !result ? '正在读取状态…' : result ? showResult ? agentStatusLabels[result.status] : preparationLabels[result.status] : '暂不可用'
  return <section className={'agent-plan' + (showResult ? '' : ' agent-plan--compact')} aria-label={showResult ? '当前情境的行动计划' : 'Agent 准备状态'} aria-busy={state.loading || busy}>
    <div className="plan-heading">{showResult && <h2>行动建议</h2>}<span className="plan-state" role="status">{label}</span></div>
    {result?.memory?.load === 'failed' && <p className="form-description" role="status">本次未加载个人画像</p>}
    {result?.memory?.save === 'failed' && <p className="form-description" role="status">本次画像未更新</p>}
    {state.error && <><p className="error-message" role="alert">记录已保存，状态暂时无法加载。{state.error}</p>
      <button type="button" className="text-button" onClick={onRefresh}>重试读取状态</button></>}
    {result && showResult && <>
      {!plan?.overview && <p className="plan-description" role="status">{result.stage || (result.status === 'not_connected' ? '愿望已保存，Agent 服务尚未配置。' : '')}</p>}
      {result.message && <p className={result.status === 'failed' ? 'error-message' : 'plan-description'}>{result.message}</p>}
      {!plan?.overview && !!result.progress?.length && <details className="plan-progress"><summary>已进行的准备</summary><ol>{result.progress.map((item, index) => <li key={index}>{item}</li>)}</ol></details>}
    </>}
    {result && !showResult && result.message && <p className={result.status === 'failed' ? 'error-message' : 'plan-description'}>{result.message}</p>}
    {showResult && interrupted && <p className="plan-description">{plan?.body ? '已保存的阶段成果' : remainingSources.length
      ? '已查到资料，尚未生成正文' : '本次尚无已保存的正文或资料来源'}</p>}
    {showResult && plan && <PlanResult plan={plan} sourceIdeas={result?.sourceIdeas} sourceWish={result?.sourceWish} />}
    {showResult && !plan?.overview && !!remainingSources.length && <div className="plan-sources"><h4>已查到的资料</h4><ul>{remainingSources.map(source => <li key={source.url}>{safeLink(source.url)
      ? <a href={safeLink(source.url)} target="_blank" rel="noopener noreferrer">{source.title}</a> : source.title}</li>)}</ul></div>}
    {actionError && <p role="alert" className="error-message">{actionError}</p>}
    {result && (showResult || result.status !== 'ready') && <div className="plan-actions">
      {active ? <button type="button" className="text-button" disabled={busy} onClick={() => { void onAction('cancel') }}>取消准备</button>
        : <button type="button" className="text-button" disabled={busy} onClick={() => { void onAction('run') }}>{result.status === 'not_connected' ? '开始准备' : '重新运行准备'}</button>}
      <button type="button" className="text-button" disabled={busy || state.loading} onClick={onRefresh}>更新状态</button>
    </div>}
  </section>
}
export function PlanResult({ plan, sourceIdeas, sourceWish }: { plan: AgentPlan; sourceIdeas?: PlanIdeaSource[]; sourceWish?: PlanWishSource | null }) {
  const references = !!plan.memoryReferences?.some(ref => ref.content) && <div className="plan-memory"><h4>本次参考</h4>
    <ul>{plan.memoryReferences.filter(ref => ref.content).map(ref => <li key={ref.id + ':' + ref.version}>
      {ref.field && <strong>{{ occupation: '身份或职业', skills: '技能', interests: '兴趣', goals: '目标', preferences: '偏好' }[ref.field]}： </strong>}{ref.content}
    </li>)}</ul></div>
  if (plan.overview?.length) return <div className="plan-result">{references}<PlanOverview parts={plan.overview}
    renderPlan={(saved, ideas, wish) => <PlanResult plan={saved} sourceIdeas={ideas} sourceWish={wish} />} /><PlanIdeaActions ideas={sourceIdeas} wish={sourceWish} /></div>
  return <div className="plan-result">
      {references}
      <h3 className="plan-title">{plan.title}</h3>
      {plan.understanding && <p>{plan.understanding}</p>}
      {!!plan.completed?.length && <><h4>已经准备好</h4><ul>{plan.completed.map((item, index) => <li key={index}>{item}</li>)}</ul></>}
      <h4>行动步骤</h4><ol className="plan-steps">{plan.steps.map((step, index) => <li key={index}>{step}</li>)}</ol>
      {plan.body && <div className="plan-markdown"><Markdown skipHtml urlTransform={safeLink} components={{
        img: () => null,
        a: ({ href, children }) => href ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>,
      }}>{plan.body}</Markdown></div>}
      {!!plan.sources?.length && <><h4>资料来源</h4><ul className="plan-sources">{plan.sources.map((source, index) => <li key={index}>{safeLink(source.url)
        ? <a href={safeLink(source.url)} target="_blank" rel="noopener noreferrer">{source.title}</a> : source.title}</li>)}</ul></>}
      {!!plan.assumptions?.length && <><h4>假设与待确认事项</h4><ul>{plan.assumptions.map((item, index) => <li key={index}>{item}</li>)}</ul></>}
      {plan.nextAction && <div className="plan-next"><h4>接下来需要你做</h4><p>{plan.nextAction}</p></div>}
      <PlanIdeaActions ideas={sourceIdeas} wish={sourceWish} />
    </div>
}
