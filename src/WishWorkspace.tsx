import { useEffect, useRef, useState, type FormEvent } from 'react'
import { type Entry, type Mode } from '../shared/types.ts'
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

export function WishWorkspace({ onExpired }: { onExpired: () => void }) {
  const [mode, setMode] = useState<Mode>('input')
  const [drafts, setDrafts] = useState<Record<Mode, string>>({ input: '', output: '' })
  const [planState, setPlanState] = useState<PlanState | null>(null)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const mounted = useRef(false)
  const planRequest = useRef(0)
  const current = modes[mode]

  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  async function loadPlan(entryId: number) {
    const requestId = ++planRequest.current
    setPlanState({ entryId, loading: true, result: null, error: '' })
    try {
      const result = await getAgentPlan(entryId)
      if (!mounted.current || requestId !== planRequest.current) return
      if (result.entryId !== entryId) throw new Error('计划与当前愿望不一致，请重试。')
      setPlanState({ entryId, loading: false, result, error: '' })
    } catch (error) {
      if (!mounted.current || requestId !== planRequest.current) return
      if (error instanceof ApiError && error.status === 401) onExpired()
      else setPlanState({ entryId, loading: false, result: null, error: error instanceof Error ? error.message : '请稍后重试。' })
    }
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
      if (mode === 'input') void loadPlan(result.entry.id)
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
            onClick={() => { setMode(value); setNotice(''); setError('') }}>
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
    {mode === 'input' && planState && <AgentPlanPanel state={planState} onRefresh={() => { void loadPlan(planState.entryId) }} />}
  </>
}
