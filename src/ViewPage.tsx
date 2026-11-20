import { useCallback, useEffect, useRef, useState } from 'react'
import type { ViewAgentRun, ViewAgentRunDetail, ViewPage as Page, ViewUserRecord, ViewWorkEvent } from '../shared/types.ts'
import { api, ApiError, ideaDeletedEvent, wishDeletedEvent } from './api.ts'
import { PlanResult } from './AgentPlanPanel.tsx'
import { PlanIdeaActions } from './PlanIdeaActions.tsx'
import { agentStatusLabels, safeLink } from './agentPresentation.ts'

const time = (value: string) => new Date(value).toLocaleString('zh-CN')
const userLabels = { input: '输入愿望', output: '输出情境', answer: '补充回答', batch: '批量愿望原文' }
const eventLabels = { created: '创建任务', status: '状态变化', progress: '实际处理', source: '找到资料', plan: '保存成果', question: '提出追问', answer: '收到回答' }

function useRecords<T extends { id: string } | { taskId: string }>(path: string, onExpired: () => void) {
  const [items, setItems] = useState<T[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [failedMore, setFailedMore] = useState(false)
  const [revision, setRevision] = useState(0)
  const request = useRef(0)
  const controller = useRef<AbortController | null>(null)
  const expired = useRef(onExpired)
  useEffect(() => { expired.current = onExpired }, [onExpired])
  const cancel = useCallback(() => { request.current++; controller.current?.abort() }, [])
  const load = useCallback(async (after: string | null = null) => {
    controller.current?.abort()
    const abort = new AbortController()
    controller.current = abort
    const id = ++request.current
    setBusy(true)
    setError('')
    setFailedMore(after !== null)
    try {
      const result = await api<Page<T>>(path + (after ? '?cursor=' + encodeURIComponent(after) : ''), { signal: abort.signal })
      if (request.current !== id) return
      setItems(previous => {
        const all = after ? [...previous, ...result.items] : result.items
        return [...new Map(all.map(item => ['id' in item ? item.id : item.taskId, item])).values()]
      })
      setCursor(result.nextCursor)
      if (!after) setRevision(value => value + 1)
    } catch (error) {
      if (request.current !== id) return
      if (error instanceof ApiError && error.status === 401) expired.current()
      else setError(error instanceof Error ? error.message : '读取失败，请重试。')
    } finally { if (request.current === id) setBusy(false) }
  }, [path])
  useEffect(() => {
    let active = true
    queueMicrotask(() => { if (active) void load() })
    return () => { active = false; cancel() }
  }, [load, cancel])
  const remove = useCallback((matches: (item: T) => boolean) => {
    cancel(); setBusy(false); setItems(previous => previous.filter(item => !matches(item)))
  }, [cancel])
  return { items, cursor, busy, error, revision, load, remove, retry: () => load(failedMore ? cursor : null) }
}

export function ViewPage({ onExpired, onBack }: { onExpired: () => void; onBack: () => void }) {
  const users = useRecords<ViewUserRecord>('/view/user-records', onExpired)
  const agents = useRecords<ViewAgentRun>('/view/agent-runs', onExpired)
  const removeUser = users.remove, reloadUsers = users.load
  useEffect(() => {
    const wishRemoved = (event: Event) => {
      const { entryId } = (event as CustomEvent<{ entryId: number }>).detail
      removeUser(item => item.kind === 'input' && item.entryId === entryId)
    }
    const ideaRemoved = () => { void reloadUsers() }
    window.addEventListener(wishDeletedEvent, wishRemoved)
    window.addEventListener(ideaDeletedEvent, ideaRemoved)
    return () => { window.removeEventListener(wishDeletedEvent, wishRemoved); window.removeEventListener(ideaDeletedEvent, ideaRemoved) }
  }, [removeUser, reloadUsers])
  const [openRuns, setOpenRuns] = useState<Set<string>>(() => new Set())
  const [focused, setFocused] = useState<string | null>(null)
  const focusedElement = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (!focused) return
    focusedElement.current?.focus({ preventScroll: true })
    focusedElement.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
  }, [focused, openRuns])
  const locate = (taskId: string) => {
    setOpenRuns(previous => new Set(previous).add(taskId))
    setFocused(taskId)
    // The linked task can be outside the current Agent page; render it directly in the same section.
  }
  const ids = agents.items.map(item => item.taskId)
  if (focused && !ids.includes(focused)) ids.unshift(focused)
  return <section className="view-page" aria-labelledby="view-title">
    <div className="view-heading"><div><p className="eyebrow">工作记录</p><h1 id="view-title">View</h1>
      <p className="form-description">从你的输入，到 Agent 实际完成的准备。</p></div>
      <button className="text-button" type="button" onClick={onBack}>返回主页</button></div>
    <div className="view-columns">
      <section className="view-column" aria-labelledby="user-records-title">
        <div className="view-section-heading"><h2 id="user-records-title">用户记录</h2>
          <button className="text-button" disabled={users.busy} onClick={() => { void users.load() }}>刷新用户记录</button></div>
        {users.items.map(item => <article className="view-card" key={item.id}>
          <div className="view-meta"><span>{userLabels[item.kind]}</span><time dateTime={item.createdAt}>{time(item.createdAt)}</time></div>
          <p className="view-excerpt">{item.text}</p>
          <details><summary>展开用户详情</summary><p className="view-text">{item.text}</p>
            {item.question && <p className="view-text">追问：{item.question}</p>}
            {item.batch && <>
              {item.batch.error && <p className="error-message">拆分：{item.batch.error}</p>}
              {item.batch.memoryError && <p className="error-message">{item.batch.memoryError}</p>}
              {!!item.batch.entries.length && <ol>{item.batch.entries.map(entry => <li key={entry.id}>{entry.text}</li>)}</ol>}
            </>}
            {item.kind === 'output' && <p className="form-description">输出提示词：上述情境原文。尚未产生 Agent 输出。</p>}
            {item.kind === 'input' && !item.taskId && <p className="form-description">尚未关联 Agent 任务。</p>}
          </details>
          {item.taskId && <button className="text-button view-related" onClick={() => locate(item.taskId!)}>查看关联任务</button>}
          {item.kind === 'input' && item.entryId && item.sourceWish && <PlanIdeaActions wish={item.sourceWish} />}
        </article>)}
        <ListFooter list={users} empty="还没有用户记录。" />
      </section>
      <section className="view-column" aria-labelledby="agent-records-title">
        <div className="view-section-heading"><h2 id="agent-records-title">Agent 记录</h2>
          <button className="text-button" disabled={agents.busy} onClick={() => { void agents.load() }}>刷新 Agent 记录</button></div>
        {ids.map(taskId => <article className={'view-card' + (focused === taskId ? ' view-card--focused' : '')} key={taskId}
          tabIndex={focused === taskId ? -1 : undefined} ref={element => { if (focused === taskId) focusedElement.current = element }}>
          <RunRecord taskId={taskId} initial={agents.items.find(item => item.taskId === taskId)} expanded={openRuns.has(taskId)}
            revision={agents.revision} onExpired={onExpired} onToggle={() => setOpenRuns(previous => {
              const next = new Set(previous)
              if (next.has(taskId)) next.delete(taskId); else next.add(taskId)
              return next
            })} />
        </article>)}
        <ListFooter list={agents} empty="还没有 Agent 任务。" />
      </section>
    </div>
  </section>
}

function ListFooter({ list, empty }: { list: { items: unknown[]; busy: boolean; error: string; cursor: string | null; load: (cursor?: string | null) => Promise<void>; retry: () => Promise<void> }; empty: string }) {
  return <div className="view-list-footer" aria-live="polite">
    {list.busy && <p role="status">正在读取记录…</p>}
    {list.error && <><p className="error-message" role="alert">{list.error}</p><button className="text-button" disabled={list.busy} onClick={() => { void list.retry() }}>重试读取记录</button></>}
    {!list.busy && !list.error && !list.items.length && <p>{empty}</p>}
    {list.cursor && !list.error && <button className="text-button" disabled={list.busy} onClick={() => { void list.load(list.cursor) }}>加载更多</button>}
  </div>
}

function RunRecord({ taskId, initial, expanded, onToggle, onExpired, revision }: {
  taskId: string; initial?: ViewAgentRun; expanded: boolean; onToggle: () => void; onExpired: () => void; revision: number
}) {
  const [detail, setDetail] = useState<ViewAgentRunDetail | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [retry, setRetry] = useState(0)
  const expired = useRef(onExpired)
  useEffect(() => { expired.current = onExpired }, [onExpired])
  const hasInitial = !!initial
  useEffect(() => {
    if (!expanded && hasInitial) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const controller = new AbortController()
    async function read() {
      setBusy(true)
      setError('')
      try {
        const result = await api<ViewAgentRunDetail>('/view/agent-runs/' + encodeURIComponent(taskId), { signal: controller.signal })
        if (stopped) return
        setDetail(result)
        if (expanded && ['queued', 'running', 'waiting_user'].includes(result.status)) timer = setTimeout(() => { void read() }, 2000)
      } catch (error) {
        if (stopped) return
        if (error instanceof ApiError && error.status === 401) expired.current()
        else setError(error instanceof Error ? error.message : '无法读取任务详情。')
      } finally { if (!stopped) setBusy(false) }
    }
    void read()
    return () => { stopped = true; controller.abort(); if (timer) clearTimeout(timer) }
  }, [taskId, expanded, retry, revision, hasInitial])
  const run = expanded ? detail ?? initial : initial ?? detail
  return <>
    {run && <><div className="view-meta"><span>{agentStatusLabels[run.status]}</span><time dateTime={run.createdAt}>{time(run.createdAt)}</time></div>
      <p className="view-excerpt">{run.input}</p><p className="view-summary">{run.summary}</p></>}
    <button className="text-button" aria-expanded={expanded} onClick={onToggle}>{expanded ? '收起 Agent 详情' : '展开 Agent 详情'}</button>
    {expanded && <div className="view-run-detail" aria-busy={busy}>
      {busy && !detail && <p role="status">正在读取任务详情…</p>}
      {error && <><p role="alert" className="error-message">{error}</p><button className="text-button" onClick={() => setRetry(value => value + 1)}>重试任务详情</button></>}
      {detail && <>
        <h3>关联输入</h3><p className="view-text">{detail.input}</p>
        <p className="form-description">最近更新：{time(detail.updatedAt)} · {detail.stage}</p>
        {detail.legacy && <p className="form-description">旧任务：仅展示已保存信息，缺失步骤未记录。</p>}
        <h3>实际工作记录</h3>
        {detail.events.length ? <ol className="view-events">{detail.events.map(event => <li key={event.id}><EventRecord event={event} /></li>)}</ol>
          : <p className="form-description">详细步骤未记录。</p>}
        {detail.legacy && !!detail.progress.length && <><h3>已有处理摘要（时间未记录）</h3><ul>{detail.progress.map((note, index) => <li key={index}>{note}</li>)}</ul></>}
        {!!detail.answers.length && <><h3>追问与回答</h3>{detail.answers.map((answer, index) => <div key={index} className="view-answer">
          <time dateTime={answer.createdAt}>{time(answer.createdAt)}</time><p className="view-text">问：{answer.question}</p><p className="view-text">答：{answer.answer}</p></div>)}</>}
        {detail.status === 'waiting_user' && detail.question && <p className="view-text">等待补充：{detail.question.text}（返回主页回答）</p>}
        {!!detail.sources.length && <><h3>已找到的资料</h3><ul>{detail.sources.map((source, index) => <li key={index}><SourceLink title={source.title} url={source.url} /></li>)}</ul></>}
        <h3>{detail.status === 'ready' ? '最终输出' : '当前保存的成果'}</h3>
        {detail.plan ? <PlanResult plan={detail.plan} sourceIdeas={detail.sourceIdeas} sourceWish={detail.sourceWish} /> : <p className="form-description">尚未保存成果。</p>}
        {detail.message && <p className={detail.status === 'failed' ? 'error-message' : 'form-description'}>{detail.message}</p>}
        {detail.status === 'cancelled' && <p className="form-description">中断原因：用户取消了准备。</p>}
        <button className="text-button" disabled={busy} onClick={() => setRetry(value => value + 1)}>刷新任务详情</button>
      </>}
    </div>}
  </>
}

function SourceLink({ title, url }: { title: string; url: string }) {
  const href = safeLink(url)
  return href ? <a href={href} target="_blank" rel="noopener noreferrer">{title}</a> : <span>{title}</span>
}
function EventRecord({ event }: { event: ViewWorkEvent }) {
  const data = event.data
  return <><div className="view-meta"><span>{eventLabels[event.kind]}{data.status ? ' · ' + agentStatusLabels[data.status] : ''}</span><time dateTime={event.createdAt}>{time(event.createdAt)}</time></div>
    {data.stage && <p className="view-text">{data.stage}</p>}{data.note && <p className="view-text">{data.note}</p>}
    {data.source && <SourceLink {...data.source} />}
    {data.question && <p className="view-text">问：{data.question.text}</p>}{data.answer && <p className="view-text">答：{data.answer}</p>}
    {data.message && <p className="view-text">{data.message}</p>}
    {data.plan && <details><summary>{data.plan.title} · 查看本次成果快照</summary><PlanResult plan={data.plan} /></details>}
  </>
}
