import { useEffect, useRef, useState, type FormEvent } from 'react'
import { type Entry, type Mode, type AgentPlanResponse, type WishBatch } from '../shared/types.ts'
import { api, ApiError, getAgentPlan, ideaDeletedEvent, wishDeletedEvent } from './api.ts'
import { AgentPlanPanel, type PlanState } from './AgentPlanPanel.tsx'
import { WishBatches } from './WishBatches.tsx'
import { insertIdeaMarker, parseIdeaBlocks } from '../shared/ideaMarkers.ts'
import { HistoricalRecommendations } from './HistoricalRecommendations.tsx'

const modes = {
  input: {
    label: '输入', subtitle: '一次记下多个愿望', placeholder: '把想做的事一起写下来，可以写成一段话，也可以分行列出。每次最多 30 个愿望。',
    examples: ['我想零基础学 Python，做一个自动整理文件的小工具；还想买一个适合通勤的新包', '#灵感[阅读助手] 做一个阅读助手：读完文章后自动出题。\n根据答题情况安排间隔复习。\n\n我想买一个通勤包'], action: '记下愿望',
  },
  output: {
    label: '输出', subtitle: '说说此刻的你', placeholder: '你现在有多少时间，或者准备去哪里？',
    examples: ['我现在有一个小时空闲，可以做点事', '把学 Python 的计划给我'], action: '获取行动建议',
  },
}

export function WishWorkspace({ onExpired, active = true, accountId }: { onExpired: () => void; active?: boolean; accountId: number }) {
  const pendingKey = 'wish-batch-pending-' + accountId
  function pendingSubmission(): { text: string; requestId: string } | null {
    try { return JSON.parse(window.sessionStorage.getItem(pendingKey) ?? 'null') } catch { return null }
  }
  const [mode, setMode] = useState<Mode>('input')
  const [drafts, setDrafts] = useState<Record<Mode, string>>(() => ({ input: pendingSubmission()?.text ?? '', output: '' }))
  const [batchRevision, setBatchRevision] = useState(0)
  const [batch, setBatch] = useState<WishBatch | null>(null)
  const [batchLoading, setBatchLoading] = useState(true)
  const [batchSaveFailed, setBatchSaveFailed] = useState(false)
  const [profileRetrying, setProfileRetrying] = useState(false)
  const [profileRetryError, setProfileRetryError] = useState('')
  const batchRequest = useRef(0)
  const pending = useRef(pendingSubmission())
  const [planState, setPlanState] = useState<PlanState | null>(null)
  const [entries, setEntries] = useState<Entry[]>([])
  const [selectedIds, setSelectedIds] = useState<Record<Mode, number | null>>({ input: null, output: null })
  const selected = useRef<Record<Mode, number | null>>({ input: null, output: null })
  const currentMode = useRef<Mode>('input')
  const selectedId = selectedIds[mode]
  const [refresh, setRefresh] = useState(0)
  const [historyError, setHistoryError] = useState('')
  const [actionBusy, setActionBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const expired = useRef(onExpired)
  useEffect(() => { expired.current = onExpired }, [onExpired])
  const [saving, setSaving] = useState(false)
  const [savedMode, setSavedMode] = useState<Mode | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const mounted = useRef(false)
  const composer = useRef<HTMLTextAreaElement | null>(null)
  const planRequest = useRef(0)
  const historyRequest = useRef(0)
  const current = modes[mode]
  const inputLocked = mode === 'input' && (batchLoading || profileRetrying || !!batch?.processing)

  useEffect(() => {
    if (!active) return
    const request = ++batchRequest.current
    const controller = new AbortController()
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    async function read() {
      try {
        const result = await api<{ batches: WishBatch[] }>('/wish-batches', { signal: controller.signal })
        if (stopped || request !== batchRequest.current) return
        const latest = result.batches[0] ?? null
        if (batchSaveFailed && latest?.requestId !== pending.current?.requestId) {
          setBatchLoading(false)
          return
        }
        setBatch(latest)
        setBatchLoading(false)
        if (latest && latest.requestId === pending.current?.requestId) {
          pending.current = null
          try { window.sessionStorage.removeItem(pendingKey) } catch { /* Storage may be unavailable. */ }
          setBatchSaveFailed(false)
          setDrafts(previous => ({ ...previous, input: '' }))
        }
        if (latest?.processing) timer = setTimeout(() => { void read() }, 2000)
      } catch (error) {
        if (stopped || request !== batchRequest.current) return
        if (error instanceof ApiError && error.status === 401) expired.current()
        else timer = setTimeout(() => { void read() }, 2000)
      }
    }
    void read()
    return () => { stopped = true; controller.abort(); if (timer) clearTimeout(timer) }
  }, [active, batchRevision, batchSaveFailed, pendingKey])

  function selectWish(entryId: number, entryMode: Mode = currentMode.current) {
    selected.current[entryMode] = entryId
    setSelectedIds(previous => ({ ...previous, [entryMode]: entryId }))
    if (entryMode !== currentMode.current) return
    planRequest.current++
    setPlanState({ entryId, loading: true, result: null, error: '' })
    setActionError('')
  }
  async function loadHistory() {
    const request = ++historyRequest.current
    try {
      const result = await api<{ entries: Entry[] }>('/entries')
      if (!mounted.current || request !== historyRequest.current) return
      setEntries(result.entries.sort((a, b) => b.id - a.id))
      setHistoryError('')
      for (const entryMode of ['output'] as const) {
        const latest = result.entries.find(entry => entry.mode === entryMode)
        if (selected.current[entryMode] === null && latest) selectWish(latest.id, entryMode)
      }
    } catch (error) {
      if (!mounted.current) return
      if (error instanceof ApiError && error.status === 401) expired.current()
      else setHistoryError('暂时无法读取已保存的愿望，可重试。')
    }
  }
  useEffect(() => {
    mounted.current = true
    const changed = () => { void loadHistory() }
    window.addEventListener(ideaDeletedEvent, changed)
    window.addEventListener(wishDeletedEvent, changed)
    queueMicrotask(() => { if (mounted.current) void loadHistory() })
    return () => { mounted.current = false; window.removeEventListener(ideaDeletedEvent, changed); window.removeEventListener(wishDeletedEvent, changed) }
  }, [])
  useEffect(() => {
    if (!active || mode !== 'output' || selectedId === null) return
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
      if (!mounted.current || selected.current[currentMode.current] !== result.entryId) return
      planRequest.current++
      setPlanState({ entryId: result.entryId, loading: false, result: next, error: '' })
      setRefresh(value => value + 1)
    } catch (error) {
      if (!mounted.current || selected.current[currentMode.current] !== result.entryId) return
      if (error instanceof ApiError && error.status === 401) expired.current()
      else setActionError(error instanceof Error ? error.message : '操作失败，请重试。')
    } finally { if (mounted.current) setActionBusy(false) }
  }

  async function retryProfile() {
    if (!batch || batch.steps.profile !== 'failed' || profileRetrying) return
    const batchId = batch.id
    setProfileRetrying(true)
    setProfileRetryError('')
    batchRequest.current++
    try {
      const result = await api<{ batch: WishBatch }>('/wish-batches/' + batchId + '/retry', { method: 'POST', body: {} })
      if (!mounted.current) return
      setBatch(previous => previous?.id === batchId ? result.batch : previous)
    } catch (error) {
      if (!mounted.current) return
      if (error instanceof ApiError && error.status === 401) expired.current()
      else setProfileRetryError(error instanceof Error ? error.message : '画像重试失败，请稍后重试。')
    } finally {
      if (mounted.current) { setProfileRetrying(false); setBatchRevision(value => value + 1) }
    }
  }

  function markIdea() {
    const field = composer.current
    if (!field || mode !== 'input' || saving || inputLocked) return
    const marked = insertIdeaMarker(drafts.input, field.selectionStart)
    if (marked.text.length > 2000) { setError('加入标记后超过 2000 字，请先缩短内容。'); return }
    setDrafts(previous => ({ ...previous, input: marked.text }))
    setSavedMode(null); setNotice(''); setError('')
    requestAnimationFrame(() => { if (mounted.current) { field.focus(); field.setSelectionRange(marked.caret, marked.caret) } })
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const text = drafts[mode].trim()
    if (!text || saving || inputLocked) return
    if (mode === 'input') {
      try { parseIdeaBlocks(text) }
      catch (error) { setError(error instanceof Error ? error.message : '请检查灵感标记。'); return }
    }
    setSaving(true)
    setSavedMode(null)
    setNotice('')
    setError('')
    setProfileRetryError('')
    try {
      if (mode === 'input') {
        batchRequest.current++
        setBatch(null)
        setBatchSaveFailed(false)
        if (pending.current?.text !== text) pending.current = { text, requestId: crypto.randomUUID() }
        try { window.sessionStorage.setItem(pendingKey, JSON.stringify(pending.current)) } catch { /* Storage may be unavailable. */ }
        const result = await api<{ batch: WishBatch }>('/wish-batches', { method: 'POST', body: pending.current })
        if (!mounted.current) return
        setBatch(result.batch)
        pending.current = null
        try { window.sessionStorage.removeItem(pendingKey) } catch { /* Storage may be unavailable. */ }
        setBatchRevision(value => value + 1)
      } else {
        const result = await api<{ entry: Entry }>('/entries', { method: 'POST', body: { mode, text } })
        if (!mounted.current) return
        setEntries(previous => [result.entry, ...previous])
        selectWish(result.entry.id, mode)
      }
      if (!mounted.current) return
      setDrafts(previous => ({ ...previous, [mode]: '' }))
      setNotice(mode === 'input' ? '' : '正在结合你的愿望整理行动建议。')
      setSavedMode(mode)
    } catch (error) {
      if (!mounted.current) return
      if (error instanceof ApiError && error.status === 401) onExpired()
      else if (mode === 'input') {
        if (error instanceof ApiError && error.status === 400) setError(error.message)
        setBatchSaveFailed(true)
        setBatchRevision(value => value + 1)
      } else setError(error instanceof Error ? error.message : '保存失败，请重试。')
    } finally { if (mounted.current) setSaving(false) }
  }

  return <>
    <section className="workspace" aria-label="愿望与情境对话框">
      <div className="workspace-top">
        <div className="mode-switch" role="group" aria-label="对话模式">
          {(['input', 'output'] as const).map(value => <button key={value} type="button"
            disabled={saving} aria-pressed={mode === value}
            onClick={() => { if (value === mode) return; planRequest.current++; currentMode.current = value; setMode(value); setNotice(''); setError(''); setActionError('');
              const entryId = selected.current[value]; setPlanState(entryId === null ? null : { entryId, loading: true, result: null, error: '' }) }}>
            <span aria-hidden="true">{value === 'input' ? '＋' : '↗'}</span> {modes[value].label}
          </button>)}
        </div>
        <span className="workspace-hint">{current.subtitle}</span>
      </div>
      <form onSubmit={submit} aria-busy={saving || inputLocked}>
        {mode === 'input' && <div className="idea-marker-tools">
          <button type="button" className="text-button" disabled={saving || inputLocked} onClick={markIdea}>插入 #灵感</button>
          <span id="idea-marker-help">#灵感 内容存入未归档；#灵感[灵感集名称] 内容直接归档，不存在时自动创建。方括号前后可留空格，也可紧贴正文。照常生成计划，空行分隔段落。</span>
        </div>}
        <label htmlFor="wish-message" className="sr-only">{current.subtitle}</label>
        <textarea ref={composer} id="wish-message" value={drafts[mode]} maxLength={2000} disabled={saving || inputLocked}
          onChange={event => { setSavedMode(null); setNotice(''); setDrafts(previous => ({ ...previous, [mode]: event.target.value })) }}
          placeholder={current.placeholder} aria-describedby={mode === 'input' ? 'storage-note idea-marker-help' : 'storage-note'} />
        <div className="composer-bottom">
          <span className="character-count">{drafts[mode].length} / 2000</span>
          <button className="submit-button" type="submit" disabled={!drafts[mode].trim() || saving || inputLocked} data-saved={savedMode === mode && !drafts[mode] && !saving && !inputLocked}>
            {saving ? '等待中…' : inputLocked ? '处理中…' : savedMode === mode && !drafts[mode] ? '已保存' : current.action}<span aria-hidden="true">↗</span>
          </button>
        </div>
      </form>
      <HistoricalRecommendations active={active && mode === 'input'} onExpired={onExpired}
        revision={[accountId, batchRevision, batch?.id, batch?.steps.plan, batch?.entries.map(entry => entry.id + ':' + entry.agentStatus).join(','),
          entries.length, planState?.result?.taskId, planState?.result?.status].join('|')} />
      <div className="examples"><span className="examples-label">试着说</span>
        {current.examples.map(example => <button type="button" key={example} disabled={saving || inputLocked}
          onClick={() => setDrafts(previous => ({ ...previous, [mode]: example }))}>{example}<span aria-hidden="true"> ↗</span></button>)}
      </div>
    </section>
    <div className="storage-note" id="storage-note"><span aria-hidden="true">◌</span> 提交后会保存到当前账号。</div>
    {error && <p role="alert" className="error-message">{error}</p>}
    {mode === 'output' && <p className="notice" role="status">{saving ? '正在保存，请稍候…' : notice}</p>}
    <div hidden={mode !== 'input'}><WishBatches batch={batch} saving={saving && mode === 'input'} failed={batchSaveFailed && !batch} loading={batchLoading}
      onRetryProfile={() => { void retryProfile() }} retrying={profileRetrying} retryError={profileRetryError} /></div>
    {mode === 'output' && <>
      {historyError && <p className="error-message" role="alert">{historyError} <button className="text-button" type="button" onClick={() => { void loadHistory() }}>重试读取愿望</button></p>}
      {!!entries.filter(entry => entry.mode === mode).length && <div className="wish-picker"><label htmlFor="saved-situation">之前的输出</label>
        <select id="saved-situation" value={selectedId ?? ''} disabled={actionBusy} onChange={event => selectWish(Number(event.target.value))}>
          {entries.filter(entry => entry.mode === mode).map(entry => <option key={entry.id} value={entry.id}>{entry.text.slice(0, 80)}</option>)}
        </select></div>}
      {planState && <AgentPlanPanel key={planState.entryId} state={planState} busy={actionBusy} actionError={actionError}
        showResult={mode === 'output' && active}
        onAction={planAction} onRefresh={() => { setRefresh(value => value + 1) }} />}
    </>}
  </>
}
