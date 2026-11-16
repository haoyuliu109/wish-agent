import { useState } from 'react'
import Markdown from 'react-markdown'
import type { AgentPlan, AgentPlanResponse } from '../shared/types.ts'
import { agentStatusLabels, safeLink } from './agentPresentation.ts'

export type PlanState = {
  entryId: number
  loading: boolean
  result: AgentPlanResponse | null
  error: string
}
export function AgentPlanPanel({ state, onRefresh, onAction, busy, actionError }: {
  state: PlanState
  onRefresh: () => void
  onAction: (action: 'run' | 'reply' | 'cancel', text?: string) => Promise<void>
  busy: boolean
  actionError: string
}) {
  const result = state.result
  const plan = result?.plan
  const active = result && ['queued', 'running', 'waiting_user'].includes(result.status)
  const label = state.loading && !result ? '读取中' : result ? agentStatusLabels[result.status] : '暂不可用'
  return <section className="agent-plan" aria-labelledby="agent-plan-title" aria-busy={state.loading || busy}>
    <div className="plan-heading"><h2 id="agent-plan-title">Agent 的计划安排</h2><span className="plan-state">{label}</span></div>
    {state.error && <><p className="error-message" role="alert">愿望已保存，计划暂时无法加载。{state.error}</p>
      <button type="button" className="text-button" onClick={onRefresh}>重试加载计划</button></>}
    {state.loading && !result && <p className="plan-description" role="status">正在读取计划安排…</p>}
    {result && <>
      <p className="plan-description" role="status">{result.stage || (result.status === 'not_connected' ? '愿望已保存，Agent 服务尚未配置。' : '')}</p>
      {result.message && <p className={result.status === 'failed' ? 'error-message' : 'plan-description'}>{result.message}</p>}
      {!!result.progress?.length && <details className="plan-progress"><summary>已进行的准备</summary><ol>{result.progress.map((item, index) => <li key={index}>{item}</li>)}</ol></details>}
    </>}
    {plan && <PlanResult plan={plan} />}
    {result?.status === 'waiting_user' && result.question && <ReplyForm key={result.question.id} question={result.question.text} busy={busy} onReply={text => onAction('reply', text)} />}
    {actionError && <p role="alert" className="error-message">{actionError}</p>}
    {result && <div className="plan-actions">
      {active ? <button type="button" className="text-button" disabled={busy} onClick={() => { void onAction('cancel') }}>取消准备</button>
        : <button type="button" className="text-button" disabled={busy} onClick={() => { void onAction('run') }}>{result.status === 'not_connected' ? '开始准备' : '重新运行准备'}</button>}
      <button type="button" className="text-button" disabled={busy || state.loading} onClick={onRefresh}>更新计划</button>
    </div>}
  </section>
}
export function PlanResult({ plan }: { plan: AgentPlan }) {
  return <div className="plan-result">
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
    </div>
}
function ReplyForm({ question, busy, onReply }: { question: string; busy: boolean; onReply: (text: string) => Promise<void> }) {
  const [reply, setReply] = useState('')
  return <form className="plan-reply" onSubmit={event => { event.preventDefault(); void onReply(reply) }}>
    <label htmlFor="agent-reply">{question}</label>
    <textarea id="agent-reply" maxLength={4000} value={reply} disabled={busy} onChange={event => setReply(event.target.value)} placeholder="补充这些信息，让 Agent 继续准备" />
    <button className="submit-button" type="submit" disabled={busy || !reply.trim()}>提交回答并继续</button>
  </form>
}
