import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import type { AgentPlanResponse, Entry } from '../shared/types.ts'
import { ideaRelationLabels, type Idea, type IdeaGraph } from '../shared/ideas.ts'
import { api, ApiError } from './api.ts'
import { AgentPlanPanel, type PlanState } from './AgentPlanPanel.tsx'
import './IdeaGraphPage.css'

const analysisLabels = { queued: '等待分析关联', running: 'Agent 正在分析关联…', ready: '关联分析完成', failed: '关联分析失败', not_configured: '灵感已保存，模型尚未配置' }
const emptyGraph: IdeaGraph = { ideas: [], edges: [], modelConfigured: false }

// A deterministic force layout keeps unrelated refreshes from moving the map.
function layout(graph: IdeaGraph, ideas: Idea[]) {
  const nodes = ideas.map((idea, i) => ({ id: idea.id, x: 450 + Math.cos(i * 2.39996) * (60 + i * 3), y: 285 + Math.sin(i * 2.39996) * (60 + i * 3) }))
  const map = new Map(nodes.map(node => [node.id, node]))
  for (let step = 0; step < 110; step++) {
    const delta = new Map(nodes.map(node => [node.id, { x: (450 - node.x) * .003, y: (285 - node.y) * .003 }]))
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j], dx = a.x - b.x || .1, dy = a.y - b.y || .1, distance = Math.max(20, Math.hypot(dx, dy))
      const force = Math.min(8, 2300 / (distance * distance))
      delta.get(a.id)!.x += dx / distance * force; delta.get(a.id)!.y += dy / distance * force
      delta.get(b.id)!.x -= dx / distance * force; delta.get(b.id)!.y -= dy / distance * force
    }
    for (const edge of graph.edges) {
      const a = map.get(edge.source), b = map.get(edge.target)
      if (!a || !b) continue
      const dx = b.x - a.x, dy = b.y - a.y, distance = Math.max(1, Math.hypot(dx, dy)), force = (distance - 130) * .012
      delta.get(a.id)!.x += dx / distance * force; delta.get(a.id)!.y += dy / distance * force
      delta.get(b.id)!.x -= dx / distance * force; delta.get(b.id)!.y -= dy / distance * force
    }
    for (const node of nodes) { node.x += delta.get(node.id)!.x; node.y += delta.get(node.id)!.y }
  }
  const xs = nodes.map(n => n.x), ys = nodes.map(n => n.y)
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2
  const scale = Math.min(2.3, 740 / Math.max(1, Math.max(...xs) - Math.min(...xs)), 420 / Math.max(1, Math.max(...ys) - Math.min(...ys)))
  return new Map(nodes.map(node => [node.id, { x: 450 + (node.x - cx) * scale, y: 280 + (node.y - cy) * scale }]))
}

export function IdeaGraphPage({ onBack, onExpired }: { onBack: () => void; onExpired: () => void }) {
  const [graph, setGraph] = useState<IdeaGraph>(emptyGraph)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [title, setTitle] = useState(''), [content, setContent] = useState(''), [tags, setTags] = useState('')
  const [entries, setEntries] = useState<Entry[]>([]), [entryId, setEntryId] = useState('')
  const [chosen, setChosen] = useState<string[]>([]), [goal, setGoal] = useState('')
  const [planEntry, setPlanEntry] = useState<number | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [zoom, setZoom] = useState(1), [pan, setPan] = useState({ x: 0, y: 0 })
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null)
  const alive = useRef(true), version = useRef(0), planRequest = useRef<{ key: string; id: string } | null>(null)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const report = useCallback((e: unknown) => {
    if (!alive.current) return
    if (e instanceof ApiError && e.status === 401) onExpired()
    else setError(e instanceof Error ? e.message : '操作失败，请重试。')
  }, [onExpired])
  const load = useCallback(async () => {
    const current = ++version.current
    try {
      const data = await api<IdeaGraph>('/ideas')
      if (alive.current && version.current === current) { setGraph(data); setLoaded(true); setError(''); setChosen(previous => previous.filter(id => data.ideas.some(idea => idea.id === id))) }
    } catch (e) { if (version.current === current) report(e) }
  }, [report])
  useEffect(() => { void Promise.resolve().then(load) }, [load])
  const analyzing = graph.ideas.some(idea => ['queued', 'running'].includes(idea.analysis))
  useEffect(() => {
    if (!analyzing) return
    const timer = window.setTimeout(() => { void load() }, error ? 5000 : 2000)
    return () => window.clearTimeout(timer)
  }, [analyzing, graph, error, load])
  async function mutate(action: () => Promise<void>) {
    if (busy) return
    setBusy(true); setError(''); setNotice('')
    try { await action(); if (alive.current) await load() } catch (e) { report(e) }
    finally { if (alive.current) setBusy(false) }
  }
  async function save(event: FormEvent) {
    event.preventDefault()
    await mutate(async () => {
      const result = await api<{ idea: Idea }>('/ideas', { method: 'POST', body: { title, content, tags: tags.split(/[,，、\n]/).map(t => t.trim()).filter(Boolean) } })
      if (!alive.current) return
      setSelected(result.idea.id); setTitle(''); setContent(''); setTags(''); setNotice('灵感已保存。')
    })
  }
  const selectedIdea = graph.ideas.find(idea => idea.id === selected)
  const nearby = graph.edges.filter(edge => edge.source === selected || edge.target === selected)
  const neighbors = new Set(nearby.flatMap(edge => [edge.source, edge.target]))
  const matches = graph.ideas.filter(idea => [idea.title, idea.content, ...idea.tags].join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())).reverse()
  const displayed = useMemo(() => {
    const all = query.trim() ? graph.ideas.filter(idea => [idea.title, idea.content, ...idea.tags].join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())) : graph.ideas
    const ids = new Set(graph.edges.filter(edge => edge.source === selected || edge.target === selected).flatMap(edge => [edge.source, edge.target]))
    if (selected) ids.add(selected)
    const visible = new Set([...graph.ideas.filter(idea => ids.has(idea.id)), ...all.slice().reverse().filter(idea => !ids.has(idea.id))].slice(0, 80).map(idea => idea.id))
    return graph.ideas.filter(idea => visible.has(idea.id))
  }, [graph, query, selected])
  const positions = useMemo(() => layout(graph, displayed), [graph, displayed])
  function choose(id: string) { setSelected(id); setConfirmDelete(null) }
  function toggle(id: string) { setChosen(previous => previous.includes(id) ? previous.filter(value => value !== id) : [...previous, id]) }
  async function generate(event: FormEvent) {
    event.preventDefault()
    await mutate(async () => {
      const key = JSON.stringify({ ids: chosen, goal })
      if (planRequest.current?.key !== key) planRequest.current = { key, id: crypto.randomUUID() }
      const result = await api<{ entryId: number }>('/ideas/plan', { method: 'POST', body: { ids: chosen, goal, requestId: planRequest.current.id } })
      if (alive.current) { setPlanEntry(result.entryId); setNotice('开发方案任务已保存，可在这里或 View 查看。') }
    })
  }
  return <section className="idea-page" aria-labelledby="idea-page-title">
    <div className="view-heading"><div><p className="eyebrow">让想法彼此连接</p><h1 id="idea-page-title">灵感图谱</h1>
      <p className="form-description">记下一个想法，顺着关联找到可以一起实现的灵感。</p></div>
      <button type="button" className="text-button" onClick={onBack}>返回主页</button></div>
    {error && <div role="alert" className="error-message">{error} <button className="text-button" onClick={() => { void load() }}>刷新图谱</button></div>}
    {notice && <p role="status" className="notice">{notice}</p>}
    {!loaded && !error && <p role="status">正在读取灵感…</p>}
    {loaded && !graph.modelConfigured && <p className="form-description">模型尚未配置，仍可保存和浏览灵感；配置后点击“重新分析关联”。</p>}
    <div className="idea-layout">
      <aside className="idea-library" aria-label="灵感库">
        <form className="idea-card idea-form" onSubmit={save}>
          <h2>记下一条灵感</h2>
          <label>标题<input value={title} maxLength={80} required onChange={e => setTitle(e.target.value)} placeholder="例如：让阅读助手自动出题" /></label>
          <label>灵感原文<textarea value={content} maxLength={2000} required onChange={e => setContent(e.target.value)} placeholder="它解决什么问题？可以怎样实现？" /></label>
          <label>标签<input value={tags} maxLength={210} onChange={e => setTags(e.target.value)} placeholder="阅读，AI，学习（最多 8 个）" /></label>
          <button type="submit" className="submit-button" disabled={busy || !title.trim() || !content.trim()}>保存灵感</button>
        </form>
        <details className="idea-card"><summary onClick={() => {
          if (entries.length) return
          void api<{ entries: Entry[] }>('/entries').then(data => { if (alive.current) setEntries(data.entries.filter(entry => entry.mode === 'input' && entry.text.length <= 2000)) }).catch(report)
        }}>从已有愿望导入</summary>
          <p className="form-description">由你选择导入，原愿望和计划保留。</p>
          <label className="idea-field">已有愿望<select value={entryId} onChange={e => setEntryId(e.target.value)}><option value="">请选择愿望</option>
            {entries.map(entry => <option key={entry.id} value={entry.id}>{entry.text.slice(0, 70)}</option>)}</select></label>
          <button className="text-button" disabled={busy || !entryId} onClick={() => { void mutate(async () => {
            const data = await api<{ idea: Idea }>('/ideas/import', { method: 'POST', body: { entryId: Number(entryId) } })
            if (alive.current) { choose(data.idea.id); setNotice('愿望已加入灵感库，重复导入不会新增。') }
          }) }}>导入选中愿望</button>
        </details>
        <div className="idea-list"><label className="idea-field">查找灵感<input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索标题、内容或标签" /></label>
          <p className="form-description">{matches.length} 条灵感 · {graph.edges.length} 条关联</p>
          {!graph.ideas.length && <p className="form-description">先保存两条灵感，Agent 就能尝试寻找它们之间的联系。</p>}
          {!!graph.ideas.length && !matches.length && <p className="form-description">没有找到相关灵感，试试其他关键词。</p>}
          <ul>{matches.map(idea => <li key={idea.id}><button className="idea-list-item" aria-pressed={selected === idea.id} onClick={() => choose(idea.id)}>
            <strong>{idea.title}</strong><small>{idea.tags.join(' · ') || '未添加标签'}</small></button></li>)}</ul>
        </div>
      </aside>
      <div className="idea-main">
        <div className="idea-map-wrap">
          <div className="idea-map-tools"><span>虚线：Agent 建议 · 实线：已确认 · 箭头：依赖方向</span><div>
            <button className="text-button" aria-label="缩小图谱" disabled={zoom <= .7} onClick={() => setZoom(z => Math.max(.7, z - .25))}>−</button>
            <button className="text-button" aria-label="放大图谱" disabled={zoom >= 2.5} onClick={() => setZoom(z => Math.min(2.5, z + .25))}>＋</button>
            <button className="text-button" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }) }}>复位</button>
          </div></div>
          <svg className="idea-map" viewBox={`${450 - 450 / zoom - pan.x} ${280 - 280 / zoom - pan.y} ${900 / zoom} ${560 / zoom}`}
            aria-label="灵感关系图，可点击节点，拖动空白处移动" role="group"
            onPointerDown={e => {
              if ((e.target as Element).closest('[data-idea-node]')) return
              e.currentTarget.setPointerCapture?.(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y }
            }} onPointerMove={e => {
              if (!drag.current) return
              const width = e.currentTarget.getBoundingClientRect().width || 900
              setPan({ x: drag.current.px + (e.clientX - drag.current.x) * 900 / width / zoom, y: drag.current.py + (e.clientY - drag.current.y) * 900 / width / zoom })
            }} onPointerUp={() => { drag.current = null }} onPointerCancel={() => { drag.current = null }}>
            <defs><marker id="idea-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#82947b" /></marker></defs>
            {graph.edges.map(edge => {
              const a = positions.get(edge.source), b = positions.get(edge.target)
              if (!a || !b) return null
              const distance = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)), inset = 23 / distance
              return <line key={edge.id} x1={a.x + (b.x - a.x) * inset} y1={a.y + (b.y - a.y) * inset} x2={b.x - (b.x - a.x) * inset} y2={b.y - (b.y - a.y) * inset}
                className={'idea-edge ' + (edge.status === 'suggested' ? 'idea-edge--suggested' : '')} opacity={!selected || edge.source === selected || edge.target === selected ? 1 : .18}
                markerEnd={edge.type === 'depends_on' ? 'url(#idea-arrow)' : undefined}><title>{ideaRelationLabels[edge.type]}：{edge.reason}</title></line>
            })}
            {displayed.map(idea => {
              const point = positions.get(idea.id)!
              return <g key={idea.id} data-idea-node="true" role="button" tabIndex={0} aria-label={'查看灵感：' + idea.title} aria-pressed={selected === idea.id}
                className={'idea-node' + (selected === idea.id ? ' idea-node--selected' : '')} opacity={!selected || selected === idea.id || neighbors.has(idea.id) ? 1 : .35}
                transform={`translate(${point.x},${point.y})`} onClick={() => choose(idea.id)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(idea.id) } }}>
                <title>{idea.title}</title><circle r={selected === idea.id ? 20 : 15} /><circle className="idea-node-core" r="4" />
                <text y="38" textAnchor="middle">{idea.title.length > 13 ? idea.title.slice(0, 12) + '…' : idea.title}</text>
              </g>
            })}
            {!graph.ideas.length && <text x="450" y="280" textAnchor="middle" className="idea-map-empty">从左侧记下第一条灵感</text>}
          </svg>
          <p className="idea-map-caption">点击圆点查看原文与关联理由，拖动空白处移动图谱。{displayed.length < graph.ideas.length && ` 当前绘制 ${displayed.length}/${graph.ideas.length} 条，可搜索或选择其他灵感。`}</p>
        </div>
        {selectedIdea ? <article className="idea-card idea-detail">
          <div className="view-section-heading"><h2>{selectedIdea.title}</h2><button className="text-button" onClick={() => toggle(selectedIdea.id)} disabled={!chosen.includes(selectedIdea.id) && chosen.length >= 8}>{chosen.includes(selectedIdea.id) ? '移出灵感集' : '加入灵感集'}</button></div>
          <p className="idea-tags">{selectedIdea.tags.map(tag => <span key={tag}>{tag}</span>)}</p>
          <p className="view-text">{selectedIdea.content}</p>
          {selectedIdea.summary && <p className="form-description">Agent 摘要：{selectedIdea.summary}</p>}
          <p className="form-description">来源：{selectedIdea.sourceEntryId ? '愿望 #' + selectedIdea.sourceEntryId : '手动记录'} · {new Date(selectedIdea.createdAt).toLocaleString('zh-CN')}</p>
          <p role="status" className="form-description">{analysisLabels[selectedIdea.analysis]}{selectedIdea.message && ' · ' + selectedIdea.message}</p>
          <button className="text-button" disabled={busy || ['queued', 'running'].includes(selectedIdea.analysis)} onClick={() => { void mutate(async () => { await api('/ideas/' + selectedIdea.id + '/analyze', { method: 'POST', body: {} }) }) }}>重新分析关联</button>
          <h3>顺着这个想法继续看</h3>
          {!nearby.length && <p className="form-description">暂时没有关联。可以添加其他灵感后重新分析，不强行建立联系。</p>}
          <ul className="idea-relations">{nearby.map(edge => {
            const other = graph.ideas.find(idea => idea.id === (edge.source === selected ? edge.target : edge.source))!
            const source = graph.ideas.find(idea => idea.id === edge.source)!
            const target = graph.ideas.find(idea => idea.id === edge.target)!
            return <li key={edge.id}><span className="idea-relation-type">{ideaRelationLabels[edge.type]} · {edge.status === 'suggested' ? 'Agent 建议' : '已确认'}</span>
              <button className="plan-link" onClick={() => choose(other.id)}>{other.title}</button>
              {edge.type === 'depends_on' && <p className="form-description">{source.title} → 依赖于 → {target.title}</p>}
              <p>{edge.reason}</p><div className="form-actions">
                {edge.status === 'suggested' && <button disabled={busy} className="text-button" onClick={() => { void mutate(async () => { await api('/idea-edges/' + edge.id, { method: 'PATCH', body: { status: 'confirmed' } }) }) }}>确认关联</button>}
                <button disabled={busy} className="text-button" onClick={() => { void mutate(async () => { await api('/idea-edges/' + edge.id, { method: 'PATCH', body: { status: 'rejected' } }) }) }}>忽略关联</button>
                <button disabled={!chosen.includes(other.id) && chosen.length >= 8} className="text-button" onClick={() => toggle(other.id)}>{chosen.includes(other.id) ? '移出灵感集' : '加入灵感集'}</button>
              </div></li>
          })}</ul>
          {confirmDelete === selectedIdea.id ? <div className="idea-delete-confirm"><p>删除这条灵感及其关联？原愿望和已生成的计划会保留。</p>
            <button className="text-button" disabled={busy} onClick={() => { void mutate(async () => { await api('/ideas/' + selectedIdea.id, { method: 'DELETE', body: {} }); if (alive.current) { setSelected(null); setConfirmDelete(null) } }) }}>确认删除灵感</button>
            <button className="text-button" onClick={() => setConfirmDelete(null)}>保留灵感</button></div>
            : <button className="text-button idea-delete" onClick={() => setConfirmDelete(selectedIdea.id)}>删除灵感</button>}
        </article> : <div className="idea-card"><p className="form-description">选择一个节点，查看灵感原文、来源与关联理由。</p></div>}
        <form className="idea-card idea-form" onSubmit={generate}>
          <h2>我的灵感集 <small>{chosen.length}/8</small></h2><p className="form-description">沿关联挑选你想结合的想法，再交给 Agent 生成开发方案。</p>
          <ul className="idea-collection">{chosen.map(id => <li key={id}>{graph.ideas.find(idea => idea.id === id)?.title}<button type="button" className="text-button" onClick={() => toggle(id)}>移除</button></li>)}</ul>
          <label>这次想做什么<textarea value={goal} maxLength={500} required onChange={e => setGoal(e.target.value)} placeholder="例如：把这些想法结合成一个两周内可演示的阅读工具" /></label>
          <button className="submit-button" disabled={busy || !chosen.length || !goal.trim()}>围绕灵感集生成开发方案</button>
        </form>
        {planEntry && <IdeaPlan key={planEntry} entryId={planEntry} onExpired={onExpired} />}
      </div>
    </div>
  </section>
}

function IdeaPlan({ entryId, onExpired }: { entryId: number; onExpired: () => void }) {
  const [state, setState] = useState<PlanState>({ entryId, loading: true, error: '', result: null })
  const [retry, setRetry] = useState(0), [busy, setBusy] = useState(false), [actionError, setActionError] = useState('')
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      try {
        const result = await api<AgentPlanResponse>('/entries/' + entryId + '/plan', { signal: abort.signal })
        if (abort.signal.aborted) return
        setState({ entryId, loading: false, error: '', result })
        if (['queued', 'running'].includes(result.status)) timer = setTimeout(() => { void load() }, 2000)
      } catch (e) {
        if (abort.signal.aborted) return
        if (e instanceof ApiError && e.status === 401) onExpired()
        else setState(previous => ({ ...previous, loading: false, error: e instanceof Error ? e.message : '状态读取失败。' }))
      }
    }
    void load()
    return () => { abort.abort(); clearTimeout(timer) }
  }, [entryId, retry, onExpired])
  return <AgentPlanPanel state={state} showResult onRefresh={() => setRetry(v => v + 1)} busy={busy} actionError={actionError}
    onAction={async (action, text) => {
      if (busy) return
      setBusy(true); setActionError('')
      try {
        await api('/entries/' + entryId + '/plan/' + action, { method: 'POST', body: { taskId: state.result?.taskId, questionId: state.result?.question?.id, text } })
        if (alive.current) setRetry(v => v + 1)
      } catch (e) {
        if (!alive.current) return
        if (e instanceof ApiError && e.status === 401) onExpired()
        else setActionError(e instanceof Error ? e.message : '操作失败。')
      } finally { if (alive.current) setBusy(false) }
    }} />
}
