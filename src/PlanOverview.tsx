import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { AgentPlan, PlanIdeaSource, PlanWishSource, PlanOverviewPart, ViewAgentRunDetail } from '../shared/types.ts'
import { api, ApiError } from './api.ts'
import { agentStatusLabels } from './agentPresentation.ts'

type PlanLink = Extract<PlanOverviewPart, { type: 'plan' }>
type RenderPlan = (plan: AgentPlan, sourceIdeas?: PlanIdeaSource[], sourceWish?: PlanWishSource | null) => ReactNode

export function PlanOverview({ parts, renderPlan }: { parts: PlanOverviewPart[]; renderPlan: RenderPlan }) {
  const [selected, setSelected] = useState<PlanLink | null>(null)
  return <>
    <p className="plan-overview">{parts.map((part, index) => part.type === 'text' ? <span key={index}>{part.text}</span>
      : part.taskId ? <button key={index} type="button" className="plan-link" aria-haspopup="dialog"
        onClick={() => setSelected(part)}>{part.label}</button> : <span key={index}>{part.label}</span>)}</p>
    {selected && <SavedPlanDialog key={selected.taskId} link={selected} onClose={() => setSelected(null)} renderPlan={renderPlan} />}
  </>
}

function SavedPlanDialog({ link, onClose, renderPlan }: { link: PlanLink; onClose: () => void; renderPlan: RenderPlan }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const [detail, setDetail] = useState<ViewAgentRunDetail | null>(null)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    const element = dialog.current!
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    if (typeof element.showModal === 'function') element.showModal()
    else element.setAttribute('open', '')
    closeButton.current?.focus({ preventScroll: true })
    return () => {
      if (typeof element.close === 'function') element.close()
      document.body.style.overflow = overflow
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    api<ViewAgentRunDetail>('/view/agent-runs/' + encodeURIComponent(link.taskId!), { signal: controller.signal }).then(result => {
      if (!active) return
      if (result.taskId !== link.taskId || result.entryId !== link.entryId || !result.plan) {
        setError('这份已保存计划暂时不可用。')
        return
      }
      setDetail(result)
    }).catch(error => {
      if (!active) return
      setError(error instanceof ApiError && [401, 404].includes(error.status)
        ? '这份计划不存在或当前账号无法访问，请确认登录状态。'
        : error instanceof Error ? error.message : '读取计划失败，请重试。')
    })
    return () => { active = false; controller.abort() }
  }, [link.entryId, link.taskId, retry])

  return createPortal(<dialog ref={dialog} className="plan-dialog" aria-modal="true" aria-labelledby="saved-plan-title"
    onCancel={event => { event.preventDefault(); onClose() }} onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); onClose() }
      if (event.key !== 'Tab') return
      const focusable = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], [tabindex="0"]')]
      const first = focusable[0]
      const last = focusable.at(-1)
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
    }}>
    <div className="plan-dialog-heading"><h2 id="saved-plan-title">{link.label}</h2>
      <button ref={closeButton} type="button" className="text-button" onClick={onClose} aria-label="关闭计划">关闭</button></div>
    <div className="plan-dialog-content" aria-busy={!detail && !error}>
      {!detail && !error && <p role="status" className="form-description">正在读取已保存的计划…</p>}
      {error && <><p role="alert" className="error-message">{error}</p><button type="button" className="text-button"
        onClick={() => { setError(''); setDetail(null); setRetry(value => value + 1) }}>重试读取计划</button></>}
      {detail && <><p className="form-description">{detail.status === 'ready' ? '已保存的完整计划'
        : '已保存的阶段草案 · ' + agentStatusLabels[detail.status]}</p>{renderPlan(detail.plan!, detail.sourceIdeas, detail.sourceWish)}</>}
    </div>
  </dialog>, document.body)
}
