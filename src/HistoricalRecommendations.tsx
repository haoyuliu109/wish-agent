import { useEffect, useRef, useState } from 'react'
import type { HistoricalRecommendation } from '../shared/types.ts'
import { api, ApiError, ideaDeletedEvent, wishDeletedEvent } from './api.ts'
import { PlanOverview } from './PlanOverview.tsx'
import { PlanResult } from './AgentPlanPanel.tsx'

export function HistoricalRecommendations({ active, revision, onExpired }: {
  active: boolean; revision: string; onExpired: () => void
}) {
  const [items, setItems] = useState<HistoricalRecommendation[]>([])
  const expired = useRef(onExpired)
  useEffect(() => { expired.current = onExpired }, [onExpired])
  useEffect(() => {
    if (!active) return
    let stopped = false
    let controller: AbortController | undefined
    async function read() {
      controller?.abort()
      const request = new AbortController()
      controller = request
      try {
        const result = await api<{ recommendations: HistoricalRecommendation[] }>('/recommendations', { signal: request.signal })
        if (!stopped && !request.signal.aborted) setItems(result.recommendations.slice(0, 3))
      } catch (error) {
        if (!stopped && !request.signal.aborted && error instanceof ApiError && error.status === 401) expired.current()
        // Optional reminders must not interrupt composing or discard a previously loaded list.
      }
    }
    function deleted(event: Event) {
      const { id, entryId } = (event as CustomEvent<{ id?: string; entryId?: number }>).detail
      setItems(previous => previous.filter(item => item.id !== id && item.entryId !== entryId))
      void read()
    }
    const focus = () => { void read() }
    void read()
    window.addEventListener(ideaDeletedEvent, deleted)
    window.addEventListener(wishDeletedEvent, deleted)
    window.addEventListener('focus', focus)
    return () => {
      stopped = true; controller?.abort()
      window.removeEventListener(ideaDeletedEvent, deleted)
      window.removeEventListener(wishDeletedEvent, deleted)
      window.removeEventListener('focus', focus)
    }
  }, [active, revision])
  if (!active || !items.length) return null
  return <section className="historical-recommendations" aria-label="历史灵感推荐">
    <h2>你之前输入过这些</h2>
    <ul>{items.map(item => <li key={item.id + ':' + item.taskId}>
      <PlanOverview parts={[{ type: 'plan', label: item.text, entryId: item.entryId, taskId: item.taskId }]}
        renderPlan={(plan, sourceIdeas, sourceWish) => <PlanResult plan={plan} sourceIdeas={sourceIdeas} sourceWish={sourceWish} />} />
    </li>)}</ul>
  </section>
}
