import { useEffect, useRef, useState, type FormEvent } from 'react'
import { type Entry, type Mode, type AgentPlanResponse } from '../shared/types.ts'
import { api, ApiError, getAgentPlan } from './api.ts'
import { AgentPlanPanel, type PlanState } from './AgentPlanPanel.tsx'

const modes = {
  input: {
    label: '输入', subtitle: '记下一个愿望', placeholder: '有没有一件，你一直想做的事？',
    examples: ['我想零基础学 Python，做一个自动整理文件的小工具', '我想买一个适合日常通勤的新包'], action: '记下愿望',
  },
  output: {
    label: '输出', subtitle: '说说此刻的你', placeholder: '你现在有多少时间，或者准备去哪里？',
    examples: ['我现在有一个小时空闲，可以做点事', '我准备去商场逛一逛'], action: '保存当前情境',
  },
}

export function WishWorkspace({ onExpired, active = true }: { onExpired: () => void; active?: boolean }) {
  const [mode, setMode] = useState<Mode>('input')
  const [drafts, setDrafts] = useState<Record<Mode, string>>({ input: '', output: '' })
  const [planState, setPlanState] = useState<PlanState | null>(null)
  const [entries, setEntries] = useState<Entry[]>([])
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const selected = useRef<number | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [historyError, setHistoryError] = useState('')
  const [actionBusy, setActionBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const expired = useRef(onExpired)
  useEffect(() => { expired.current = onExpired }, [onExpired])
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const mounted = useRef(false)
  const planRequest = useRef(0)
  const current = modes[mode]

  function selectWish(entryId: number) {
    selected.current = entryId
    planRequest.current++
    setSelectedId(entryId)
    setPlanState({ entryId, loading: true, result: null, error: '' })
    setActionError('')
  }
  async function loadHistory() {
    try {
      const result = await api<{ entries: Entry[] }>('/entries')
      if (!mounted.current) return
      const wishes = result.entries.filter(entry => entry.mode === 'input')
      setEntries(previous => [...new Map([...wishes, ...previous].map(entry => [entry.id, entry])).values()].sort((a, b) => b.id - a.id))
      setHistoryError('')
      if (selected.current === null && wishes[0]) selectWish(wishes[0].id)
    } catch (error) {
      if (!mounted.current) return
      if (error instanceof ApiError && error.status === 401) expired.current()
      else setHistoryError('暂时无法读取已保存的愿望，可重试。')
    }
  }
  useEffect(() => {
    mounted.current = true
    queueMicrotask(() => { if (mounted.current) void loadHistory() })
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    if (!active || mode !== 'input' || selectedId === null) return
    const entryId = selectedId
    const requestId = ++planRequest.current
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    async function read() {
      setPlanState(previous => previous?.entryId === entryId ? { ...previous, loading: true, error: '' } : { entryId, loading: true, result: null, error: '' })
      try {
        const result = await getAgentPlan(entryId, controller.signal)
        if (stopped || requestId !== planRequest.current) return
        if (result.entryId !== entryId) throw new Error('计划与当前愿望不一致，请重试。')
        setPlanState({ entryId, loading: false, result, error: '' })
        if (result.status === 'queued' || result.status === 'running') timer = setTimeout(() => { void read() }, 2000)
      } catch (error) {
        if (stopped || requestId !== planRequest.current) return
        if (error instanceof ApiError && error.status === 401) expired.current()
        else setPlanState(previous => ({ entryId, loading: false, result: previous?.entryId === entryId ? previous.result : null, error: error instanceof Error ? error.message : '请稍后重试。' }))
      }
    }
    void read()
    return () => { stopped = true; controller.abort(); if (timer) clearTimeout(timer) }
  }, [selectedId, mode, refresh, active])

  async function planAction(action: 'run' | 'reply' | 'cancel', text?: string) {
    const result = planState?.result
    if (!result || actionBusy) return
    setActionBusy(true)
    setActionError('')
    try {
      const next = await api<AgentPlanResponse>('/entries/' + result.entryId + '/plan/' + action, {
        method: 'POST', body: { taskId: result.taskId, questionId: result.question?.id, text },
      })
      if (!mounted.current || selected.current !== result.entryId) return
      planRequest.current++
      setPlanState({ entryId: result.entryId, loading: false, result: next, error: '' })
      setRefresh(value => value + 1)
    } catch (error) {
      if (!mounted.current || selected.current !== result.entryId) return
      if (error instanceof ApiError && error.status === 401) expired.current()
      else setActionError(error instanceof Error ? error.message : '操作失败，请重试。')
    } finally { if (mounted.current) setActionBusy(false) }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const text = drafts[mode].trim()
    if (!text || saving) return
    setSaving(true)
    setNotice('')
    setError('')
    try {
      const result = await api<{ entry: Entry }>('/entries', { method: 'POST', body: { mode, text } })
      if (!mounted.current) return
      setDrafts(previous => ({ ...previous, [mode]: '' }))
      setNotice(mode === 'input' ? '愿望已保存。' : '当前情境已保存。')
      if (mode === 'input') {
        setEntries(previous => [result.entry, ...previous])
        selectWish(result.entry.id)
      }
    } catch (error) {
      if (!mounted.current) return
      if (error instanceof ApiError && error.status === 401) onExpired()
      else setError(error instanceof Error ? error.message : '保存失败，请重试。')
    } finally { if (mounted.current) setSaving(false) }
  }

  return <>
    <section className="workspace" aria-label="愿望与情境对话框">
      <div className="workspace-top">
        <div className="mode-switch" role="group" aria-label="对话模式">
          {(['input', 'output'] as const).map(value => <button key={value} type="button"
            disabled={saving} aria-pressed={mode === value}
            onClick={() => { if (value === mode) return; planRequest.current++; setMode(value); setNotice(''); setError('') }}>
            <span aria-hidden="true">{value === 'input' ? '＋' : '↗'}</span> {modes[value].label}
          </button>)}
        </div>
        <span className="workspace-hint">{current.subtitle}</span>
      </div>
      <form onSubmit={submit} aria-busy={saving}>
        <label htmlFor="wish-message" className="sr-only">{current.subtitle}</label>
        <textarea id="wish-message" value={drafts[mode]} maxLength={2000} disabled={saving}
          onChange={event => setDrafts(previous => ({ ...previous, [mode]: event.target.value }))}
          placeholder={current.placeholder} aria-describedby="storage-note" />
        <div className="composer-bottom">
          <span className="character-count">{drafts[mode].length} / 2000</span>
          <button className="submit-button" type="submit" disabled={!drafts[mode].trim() || saving}>
            {saving ? '正在保存…' : current.action}<span aria-hidden="true">↗</span>
          </button>
        </div>
      </form>
      <div className="examples"><span className="examples-label">试着说</span>
        {current.examples.map(example => <button type="button" key={example} disabled={saving}
          onClick={() => setDrafts(previous => ({ ...previous, [mode]: example }))}>{example}<span aria-hidden="true"> ↗</span></button>)}
      </div>
    </section>
    <div className="storage-note" id="storage-note"><span aria-hidden="true">◌</span> 提交后会保存到当前账号。</div>
    {error && <p role="alert" className="error-message">{error}</p>}
    <p className="notice" role="status">{notice}</p>
    {mode === 'input' && <>
      {historyError && <p className="error-message" role="alert">{historyError} <button className="text-button" type="button" onClick={() => { void loadHistory() }}>重试读取愿望</button></p>}
      {!!entries.length && <div className="wish-picker"><label htmlFor="saved-wish">已保存的愿望</label>
        <select id="saved-wish" value={selectedId ?? ''} disabled={actionBusy} onChange={event => selectWish(Number(event.target.value))}>
          {entries.map(entry => <option key={entry.id} value={entry.id}>{entry.text.slice(0, 80)}</option>)}
        </select></div>}
      {planState && <AgentPlanPanel key={planState.entryId} state={planState} busy={actionBusy} actionError={actionError}
        onAction={planAction} onRefresh={() => { setRefresh(value => value + 1) }} />}
    </>}
  </>
}
