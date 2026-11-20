import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { ideaRelationLabels, type Idea, type IdeaGraph, type IdeaCollection } from '../shared/ideas.ts'
import { api, ApiError, deleteIdea, ideaDeletedEvent, getIdeaGraph, createCollection, updateCollection, deleteCollection, moveIdea } from './api.ts'
import './IdeaGraphPage.css'

const analysisLabels = { queued: '等待分析关联', running: 'Agent 正在分析关联…', ready: '关联分析完成', failed: '关联分析失败', not_configured: '灵感已保存，模型尚未配置' }
const emptyGraph: IdeaGraph = { ideas: [], edges: [], collections: [], modelConfigured: false }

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
  const [error, setError] = useState(''), [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [currentView, setCurrentView] = useState<string | undefined>(undefined)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)
  const [showNewCollection, setShowNewCollection] = useState(false)
  const [newCollectionName, setNewCollectionName] = useState('')
  const [collectionError, setCollectionError] = useState('')
  const [editingCollection, setEditingCollection] = useState<IdeaCollection | null>(null)
  const [editCollectionName, setEditCollectionName] = useState(''), [editCollectionDesc, setEditCollectionDesc] = useState('')
  const [movingIdeaId, setMovingIdeaId] = useState<string | null>(null)
  const [moveTarget, setMoveTarget] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [zoom, setZoom] = useState(1), [pan, setPan] = useState({ x: 0, y: 0 })
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null)
  const alive = useRef(true), version = useRef(0), busyRef = useRef(false)
  const viewRef = useRef<string | undefined>(undefined)
  const archiveRef = useRef<HTMLElement>(null), archiveTrigger = useRef<HTMLButtonElement>(null)
  const collectionInput = useRef<HTMLInputElement>(null), newCollectionTrigger = useRef<HTMLButtonElement>(null)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const report = useCallback((e: unknown) => {
    if (!alive.current) return
    if (e instanceof ApiError && e.status === 401) onExpired()
    else setError(e instanceof Error ? e.message : '操作失败，请重试。')
  }, [onExpired])
  const load = useCallback(async () => {
    const current = ++version.current
    try {
      const data = await getIdeaGraph(viewRef.current)
      if (alive.current && version.current === current) {
        setGraph(data)
        setLoaded(true)
        setError('')
        setSelected(previous => data.ideas.some(idea => idea.id === previous) ? previous : null)
      }
    } catch (e) { if (version.current === current) report(e) }
  }, [report])
  useEffect(() => { void load() }, [load])
  useEffect(() => { if (showNewCollection) collectionInput.current?.focus() }, [showNewCollection])
  useEffect(() => {
    if (!mobileOpen) return
    const overflow = document.body.style.overflow
    const trigger = archiveTrigger.current
    document.body.style.overflow = 'hidden'
    archiveRef.current?.querySelector<HTMLButtonElement>('.idea-archive-close')?.focus()
    const media = window.matchMedia?.('(max-width: 850px)')
    const resize = () => { if (!media?.matches) setMobileOpen(false) }
    media?.addEventListener('change', resize)
    return () => {
      document.body.style.overflow = overflow
      media?.removeEventListener('change', resize)
      trigger?.focus()
    }
  }, [mobileOpen])
  useEffect(() => {
    const removed = (event: Event) => {
      const { id } = (event as CustomEvent<{ id: string }>).detail
      version.current++
      setGraph(previous => ({ ...previous, ideas: previous.ideas.filter(idea => idea.id !== id),
        edges: previous.edges.filter(edge => edge.source !== id && edge.target !== id) }))
      setSelected(previous => previous === id ? null : previous)
      setConfirmDelete(previous => previous === id ? null : previous)
      void load()
    }
    window.addEventListener(ideaDeletedEvent, removed)
    return () => window.removeEventListener(ideaDeletedEvent, removed)
  }, [load])
  const analyzing = graph.ideas.some(idea => ['queued', 'running'].includes(idea.analysis))
  useEffect(() => {
    if (!analyzing || busy) return
    const timer = window.setTimeout(() => { void load() }, error ? 5000 : 2000)
    return () => window.clearTimeout(timer)
  }, [analyzing, graph, error, busy, load])
  async function mutate(action: () => Promise<void>, refresh = true, onError = report) {
    if (busyRef.current) return
    busyRef.current = true
    version.current++
    setBusy(true); setError(''); setNotice('')
    try { await action(); if (alive.current && refresh) await load() } catch (e) { if (alive.current) onError(e) }
    finally { busyRef.current = false; if (alive.current) setBusy(false) }
  }
  function switchView(id: string | undefined) {
    setMobileOpen(false)
    if (viewRef.current === id) return
    viewRef.current = id
    version.current++
    setCurrentView(id)
    setQuery(''); setSelected(null); setConfirmDelete(null)
    setError(''); setNotice(''); setLoaded(false)
    setZoom(1); setPan({ x: 0, y: 0 })
    setGraph(previous => ({ ...previous, ideas: [], edges: [] }))
    void load()
  }
  const matches = useMemo(() => graph.ideas.filter(idea =>
    [idea.title, idea.content, ...idea.tags].join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())).reverse(), [graph.ideas, query])
  const matchIds = new Set(matches.map(idea => idea.id))
  const matchingEdges = graph.edges.filter(edge => matchIds.has(edge.source) && matchIds.has(edge.target))
  const selectedIdea = matches.find(idea => idea.id === selected)
  const nearby = matchingEdges.filter(edge => edge.source === selected || edge.target === selected)
  const neighbors = new Set(nearby.flatMap(edge => [edge.source, edge.target]))
  const displayed = useMemo(() => {
    const priority = new Set(graph.edges.filter(edge => edge.source === selected || edge.target === selected).flatMap(edge => [edge.source, edge.target]))
    if (selected) priority.add(selected)
    return [...matches.filter(idea => priority.has(idea.id)), ...matches.filter(idea => !priority.has(idea.id))].slice(0, 80)
  }, [graph.edges, matches, selected])
  const positions = useMemo(() => layout(graph, displayed), [graph, displayed])
  const scopeName = graph.collections.find(collection => collection.id === currentView)?.name ?? '未归档'
  function choose(id: string) { setSelected(id); setConfirmDelete(null) }
  async function handleMoveIdea() {
    if (!movingIdeaId) return
    await mutate(async () => {
      await moveIdea(movingIdeaId, moveTarget)
      if (!alive.current) return
      const targetName = moveTarget === null ? '未归档' : graph.collections.find(collection => collection.id === moveTarget)?.name
      setNotice('已移动到“' + targetName + '”。')
      setMovingIdeaId(null); setMoveTarget(null)
    })
  }
  function cancelNewCollection() {
    setShowNewCollection(false); setNewCollectionName(''); setCollectionError('')
    newCollectionTrigger.current?.focus()
  }
  async function handleCreateCollection(event: FormEvent) {
    event.preventDefault()
    const name = newCollectionName.trim()
    if (!name) { setCollectionError('请输入灵感集名称。'); return }
    if (graph.collections.some(collection => collection.name === name)) { setCollectionError('已存在同名灵感集。'); return }
    setCollectionError('')
    await mutate(async () => {
      const { collection } = await createCollection({ name })
      if (!alive.current) return
      setGraph(previous => ({ ...previous, collections: [...previous.collections, collection] }))
      cancelNewCollection()
      switchView(collection.id)
    }, false, e => {
      if (e instanceof ApiError && e.status === 401) onExpired()
      else setCollectionError(e instanceof Error ? e.message : '创建失败，请重试。')
    })
  }
  async function handleUpdateCollection() {
    if (!editingCollection) return
    await mutate(async () => {
      const description = editCollectionDesc.trim()
      await updateCollection(editingCollection.id, {
        name: editCollectionName.trim(),
        ...(description === editingCollection.description ? {} : { description }),
      })
      if (alive.current) { setEditingCollection(null); setNotice('灵感集已更新。') }
    })
  }
  async function handleDeleteCollection() {
    if (!editingCollection || !window.confirm('确定要删除灵感集“' + editingCollection.name + '”吗？其中的灵感将回归未归档状态。')) return
    await mutate(async () => {
      await deleteCollection(editingCollection.id)
      if (!alive.current) return
      setGraph(previous => ({ ...previous, collections: previous.collections.filter(collection => collection.id !== editingCollection.id) }))
      setEditingCollection(null)
      if (viewRef.current === editingCollection.id) switchView(undefined)
      else await load()
      setNotice('灵感集已删除，灵感已回归未归档。')
    }, false)
  }
  return <section className="idea-page" aria-labelledby="idea-page-title">
    <div className="view-heading"><h1 id="idea-page-title">灵感图谱</h1>
      <button type="button" className="text-button" onClick={onBack}>返回主页</button></div>
    {error && <div role="alert" className="error-message">{error} <button className="text-button" onClick={() => { void load() }}>刷新图谱</button></div>}
    {notice && <p role="status" className="notice">{notice}</p>}
    <div className={'idea-layout' + (sidebarCollapsed ? ' idea-layout--collapsed' : '')}>
      {mobileOpen && <button className="idea-archive-backdrop" aria-label="关闭归档遮罩" onClick={() => setMobileOpen(false)} />}
      <aside ref={archiveRef} id="idea-archive" className={'idea-archive' + (mobileOpen ? ' idea-archive--open' : '')}
        aria-label="归档" role={mobileOpen ? 'dialog' : undefined} aria-modal={mobileOpen || undefined}
        onKeyDown={e => {
          if (!mobileOpen) return
          if (e.key === 'Escape') { e.preventDefault(); setMobileOpen(false) }
          if (e.key === 'Tab') {
            const controls = [...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)')].filter(control => control.getClientRects().length)
            const first = controls[0], last = controls.at(-1)
            if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus() }
            else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus() }
          }
        }}>
        <div className="idea-archive-heading"><h2>归档</h2>
          <button className="idea-archive-toggle" aria-label={sidebarCollapsed ? '展开归档左栏' : '折叠归档左栏'} aria-expanded={!sidebarCollapsed}
            aria-controls="idea-archive-content" title={sidebarCollapsed ? '展开归档左栏' : '折叠归档左栏'} onClick={() => setSidebarCollapsed(value => !value)}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
              <path d={sidebarCollapsed ? 'M6 4 10 8 6 12' : 'M10 4 6 8 10 12'} />
            </svg>
          </button>
          <button className="idea-archive-close" aria-label="关闭归档" onClick={() => setMobileOpen(false)}>×</button>
        </div>
        <div id="idea-archive-content" className="idea-archive-content" hidden={sidebarCollapsed && !mobileOpen}>
          <nav className="idea-archive-list" aria-label="切换灵感集">
            <button className={'idea-archive-item' + (currentView === undefined ? ' active' : '')} aria-current={currentView === undefined ? 'page' : undefined}
              disabled={busy} onClick={() => switchView(undefined)}>未归档</button>
            {graph.collections.map(collection => <div className="idea-archive-row" key={collection.id}>
              <button className={'idea-archive-item' + (currentView === collection.id ? ' active' : '')} title={collection.name}
                aria-current={currentView === collection.id ? 'page' : undefined} disabled={busy} onClick={() => switchView(collection.id)}><span>{collection.name}</span></button>
              <button className="idea-archive-menu" title={'编辑灵感集：' + collection.name} aria-label={'编辑灵感集：' + collection.name}
                disabled={busy} onClick={() => {
                  setMobileOpen(false)
                  setEditCollectionName(collection.name); setEditCollectionDesc(collection.description)
                  setEditingCollection(collection)
                }}>⋯</button>
            </div>)}
          </nav>
          <div className="idea-archive-create">
            <button ref={newCollectionTrigger} className="idea-new-collection" disabled={busy} aria-expanded={showNewCollection}
              aria-controls="idea-new-collection-form" onClick={() => { setShowNewCollection(true); collectionInput.current?.focus() }}>＋ 新建灵感集</button>
            {showNewCollection && <form id="idea-new-collection-form" onSubmit={handleCreateCollection}>
              <label htmlFor="idea-collection-name">灵感集名称</label>
              <input ref={collectionInput} id="idea-collection-name" maxLength={50} value={newCollectionName} disabled={busy}
                aria-invalid={!!collectionError} aria-describedby={collectionError ? 'idea-collection-error' : undefined}
                placeholder="输入名称" onChange={e => { setNewCollectionName(e.target.value); setCollectionError('') }} />
              {collectionError && <p id="idea-collection-error" role="alert">{collectionError}</p>}
              <div className="idea-create-actions"><button type="submit" disabled={busy || !newCollectionName.trim()}>{busy ? '创建中…' : '创建'}</button>
                <button type="button" disabled={busy} onClick={cancelNewCollection}>取消</button></div>
            </form>}
          </div>
        </div>
      </aside>
      <div className="idea-main">
        <section className="idea-card idea-list" aria-labelledby="idea-search-title">
          <div className="idea-search-heading"><h2 id="idea-search-title">查找灵感</h2>
            <button ref={archiveTrigger} className="idea-archive-open" aria-controls="idea-archive" aria-expanded={mobileOpen} onClick={() => setMobileOpen(true)}>归档</button></div>
          <label className="idea-field"><span>在“{scopeName}”中查找</span><input type="search" value={query} disabled={!loaded}
            onChange={e => { setQuery(e.target.value); setSelected(null); setConfirmDelete(null) }} placeholder="搜索标题、内容或标签" /></label>
          {loaded && <p className="form-description">{matches.length} 条灵感 · {matchingEdges.length} 条关联</p>}
          <ul>{matches.map(idea => <li key={idea.id}><button className="idea-list-item" aria-pressed={selected === idea.id} onClick={() => choose(idea.id)}>
            <strong>{idea.title}</strong><small>{idea.tags.join(' · ') || '未添加标签'}</small></button></li>)}</ul>
        </section>
        <section className="idea-map-wrap" aria-labelledby="idea-map-title">
          <div className="idea-map-heading"><h2 id="idea-map-title">灵感图谱</h2><span title={scopeName}>{scopeName}</span></div>
          <div className="idea-map-tools"><span>虚线：Agent 建议 · 实线：已确认 · 箭头：依赖方向</span><div>
            <button className="text-button" aria-label="缩小图谱" disabled={zoom <= .7} onClick={() => setZoom(z => Math.max(.7, z - .25))}>−</button>
            <button className="text-button" aria-label="放大图谱" disabled={zoom >= 2.5} onClick={() => setZoom(z => Math.min(2.5, z + .25))}>＋</button>
            <button className="text-button" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }) }}>复位</button>
          </div></div>
          {!matches.length && <div className="idea-map-empty" role="status">
            {!loaded ? (error ? '灵感暂未加载，请重试。' : '正在读取灵感…') : query.trim() ? <><p>未找到相关灵感</p><button className="text-button" onClick={() => setQuery('')}>清空搜索</button></> : <><p>{currentView === undefined ? '暂无未归档灵感' : '这个灵感集还没有灵感'}</p><small>可在主页通过 #灵感 收录，或将已有灵感移动到这里。</small></>}
          </div>}
          {!!matches.length && <svg className="idea-map" viewBox={[450 - 450 / zoom - pan.x, 280 - 280 / zoom - pan.y, 900 / zoom, 560 / zoom].join(' ')}
            aria-label="灵感关系图，可点击节点，拖动空白处移动" role="group"
            onPointerDown={e => {
              if ((e.target as Element).closest('[data-idea-node]')) return
              e.currentTarget.setPointerCapture?.(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y }
            }} onPointerMove={e => {
              if (!drag.current) return
              const width = e.currentTarget.getBoundingClientRect().width || 900
              setPan({ x: drag.current.px + (e.clientX - drag.current.x) * 900 / width / zoom, y: drag.current.py + (e.clientY - drag.current.y) * 900 / width / zoom })
            }} onPointerUp={() => { drag.current = null }} onPointerCancel={() => { drag.current = null }}>
            <defs><marker id="idea-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#8a8e99" /></marker></defs>
            {matchingEdges.map(edge => {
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
                transform={'translate(' + point.x + ',' + point.y + ')'} onClick={() => choose(idea.id)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(idea.id) } }}>
                <title>{idea.title}</title><circle r={selected === idea.id ? 20 : 15} /><circle className="idea-node-core" r="4" />
                <text y="38" textAnchor="middle">{idea.title.length > 13 ? idea.title.slice(0, 12) + '…' : idea.title}</text>
              </g>
            })}
          </svg>}
          <p className="idea-map-caption">点击圆点查看原文与关联理由，拖动空白处移动图谱。{displayed.length < matches.length && ' 当前绘制 ' + displayed.length + '/' + matches.length + ' 条，可搜索或选择其他灵感。'}</p>
        {selectedIdea && <article className="idea-card idea-detail">
          <div className="view-section-heading"><h2>{selectedIdea.title}</h2></div>
          <div className="idea-detail-header">
            <span className="idea-collection-badge">
              {selectedIdea.collectionId === null
                ? '📥 未归档'
                : `📁 ${graph.collections.find(c => c.id === selectedIdea.collectionId)?.name ?? '未知灵感集'}`
              }
            </span>
            <button className="text-button" onClick={() => { setMovingIdeaId(selectedIdea.id); setMoveTarget(selectedIdea.collectionId) }}>移动到...</button>
          </div>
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
                {edge.status === 'suggested' && <button disabled={busy} className="text-button" onClick={() => { void mutate(async () => { await api('/idea-edges/' + edge.id + '/update', { method: 'POST', body: { status: 'confirmed' } }) }) }}>确认关联</button>}
                <button disabled={busy} className="text-button" onClick={() => { void mutate(async () => { await api('/idea-edges/' + edge.id + '/update', { method: 'POST', body: { status: 'rejected' } }) }) }}>忽略关联</button>
              </div></li>
          })}</ul>
          {confirmDelete === selectedIdea.id ? <div className="idea-delete-confirm"><p>删除这条灵感及其关联？对应的输入愿望会从愿望列表移除，已生成的计划和工作记录会保留。</p>
            <button className="text-button" disabled={busy} onClick={() => { void mutate(async () => { await deleteIdea(selectedIdea.id) }) }}>确认删除灵感</button>
            <button className="text-button" onClick={() => setConfirmDelete(null)}>保留灵感</button></div>
            : <button className="text-button idea-delete" onClick={() => setConfirmDelete(selectedIdea.id)}>删除灵感</button>}
        </article>}

        </section>
      </div>
    </div>
    {movingIdeaId && (
      <div className="dialog-overlay" onClick={() => setMovingIdeaId(null)}>
        <div role="dialog" aria-modal="true" aria-label="移动灵感" className="dialog-box small" onClick={e => e.stopPropagation()}>
          <h3>移动灵感</h3>
          <div className="move-options">
            <button
              className={moveTarget === null ? 'move-option active' : 'move-option'}
              onClick={() => setMoveTarget(null)}
            >
              📥 未归档
            </button>
            {graph.collections.map(col => (
              <button
                key={col.id}
                className={moveTarget === col.id ? 'move-option active' : 'move-option'}
                onClick={() => setMoveTarget(col.id)}
              >
                📁 {col.name}
              </button>
            ))}
          </div>
          <div className="dialog-actions">
            <button disabled={busy} onClick={() => setMovingIdeaId(null)}>取消</button>
            <button disabled={busy} onClick={handleMoveIdea}>确认移动</button>
          </div>
        </div>
      </div>
    )}
    {editingCollection && (
      <div className="dialog-overlay" onClick={() => setEditingCollection(null)}>
        <div role="dialog" aria-modal="true" aria-label="编辑灵感集" className="dialog-box" onClick={e => e.stopPropagation()}>
          <h3>编辑灵感集</h3>
          <div className="dialog-form">
            <div className="form-row">
              <label>名称：</label>
              <input
                type="text"
                maxLength={50}
                value={editCollectionName}
                onChange={e => setEditCollectionName(e.target.value)}
              />
            </div>
            <div className="form-row">
              <label>描述：</label>
              <textarea
                maxLength={500}
                value={editCollectionDesc}
                onChange={e => setEditCollectionDesc(e.target.value)}
                rows={3}
              />
            </div>
          </div>
          <div className="dialog-actions">
            <button
              className="danger-btn"
              onClick={handleDeleteCollection}
              disabled={busy}
            >
              删除灵感集
            </button>
            <div className="spacer"></div>
            <button onClick={() => setEditingCollection(null)}>取消</button>
            <button onClick={handleUpdateCollection} disabled={busy}>保存</button>
          </div>
        </div>
      </div>
    )}
  </section>
}
