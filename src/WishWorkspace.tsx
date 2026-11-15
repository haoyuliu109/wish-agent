import { useEffect, useRef, useState, type FormEvent } from 'react'
import { type Entry, type Mode } from '../shared/types.ts'
import { api, ApiError } from './api.ts'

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
  const [entries, setEntries] = useState<Entry[]>([])
  const [historyState, setHistoryState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [historyError, setHistoryError] = useState('')
  const [reload, setReload] = useState(0)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const mounted = useRef(false)
  const current = modes[mode]

  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => {
    let active = true
    setHistoryState('loading')
    api<{ entries: Entry[] }>('/entries').then(result => {
      if (active) { setEntries(result.entries); setHistoryState('ready') }
    }).catch(error => {
      if (!active) return
      if (error instanceof ApiError && error.status === 401) onExpired()
      else { setHistoryState('error'); setHistoryError(error instanceof Error ? error.message : '读取记录失败。') }
    })
    return () => { active = false }
  }, [reload, onExpired])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const text = drafts[mode].trim()
    if (!text || saving || historyState !== 'ready') return
    setSaving(true)
    setNotice('')
    setError('')
    try {
      const result = await api<{ entry: Entry }>('/entries', { method: 'POST', body: { mode, text } })
      if (!mounted.current) return
      setEntries(previous => [result.entry, ...previous])
      setDrafts(previous => ({ ...previous, [mode]: '' }))
      setNotice('已保存到当前账号。Agent 尚未接入，暂不进行调研或生成行动包。')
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
          <button className="submit-button" type="submit" disabled={!drafts[mode].trim() || saving || historyState !== 'ready'}>
            {saving ? '正在保存…' : current.action}<span aria-hidden="true">↗</span>
          </button>
        </div>
      </form>
      <div className="examples"><span className="examples-label">试着说</span>
        {current.examples.map(example => <button type="button" key={example} disabled={saving}
          onClick={() => setDrafts(previous => ({ ...previous, [mode]: example }))}>{example}<span aria-hidden="true"> ↗</span></button>)}
      </div>
    </section>
    <div className="storage-note" id="storage-note"><span aria-hidden="true">◌</span> 记录已按账号保存，刷新后仍保留。Agent 与联网搜索待接入。</div>
    {error && <p role="alert" className="error-message">{error}</p>}
    <p className="notice" role="status">{notice}</p>
    <section className="entries" aria-labelledby="entries-title">
      <div className="section-heading"><h2 id="entries-title">我的记录</h2><span>{entries.length} 条</span></div>
      {historyState === 'loading' && <p role="status" className="form-description">正在读取记录…</p>}
      {historyState === 'error' && <div><p role="alert" className="error-message">{historyError}</p>
        <button type="button" className="text-button" onClick={() => setReload(previous => previous + 1)}>重新读取记录</button></div>}
      {historyState === 'ready' && entries.length === 0 && <p className="empty-history">还没有记录。从上面记下第一件想做的事。</p>}
      <ol>{entries.map(entry => <li key={entry.id}>
        <span className="entry-type">{entry.mode === 'input' ? '愿望' : '情境'}</span>
        <div className="entry-content"><p>{entry.text}</p><time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString('zh-CN')}</time></div>
      </li>)}</ol>
    </section>
  </>
}
