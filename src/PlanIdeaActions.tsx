import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { PlanIdeaSource, PlanWishSource } from '../shared/types.ts'
import { deleteIdea, deleteWish, ideaDeletedEvent, wishDeletedEvent } from './api.ts'

type ActionSource = PlanIdeaSource & { entryId?: number }

export function PlanIdeaActions({ ideas, wish }: { ideas?: PlanIdeaSource[]; wish?: PlanWishSource | null }) {
  const sources: ActionSource[] = ideas?.length ? ideas : wish ? [{ ...wish, id: 'entry:' + wish.entryId }] : []
  if (!sources.length) return null
  return <div className="plan-idea-actions" aria-label="计划来源灵感" aria-live="polite">
    {sources.map(idea => <IdeaAction key={idea.id} idea={idea} showTitle={sources.length > 1} />)}
  </div>
}

function IdeaAction({ idea, showTitle }: { idea: ActionSource; showTitle: boolean }) {
  const [deleted, setDeleted] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const isDeleted = idea.deleted || deleted
  const noun = idea.entryId ? '愿望' : '灵感'
  useEffect(() => {
    const changed = (event: Event) => {
      if ((event as CustomEvent<{ id: string }>).detail.id === idea.id) { setDeleted(true); setConfirm(false) }
    }
    window.addEventListener(ideaDeletedEvent, changed)
    const wishChanged = (event: Event) => {
      if ((event as CustomEvent<{ entryId: number }>).detail.entryId === idea.entryId) { setDeleted(true); setConfirm(false) }
    }
    window.addEventListener(wishDeletedEvent, wishChanged)
    return () => { window.removeEventListener(ideaDeletedEvent, changed); window.removeEventListener(wishDeletedEvent, wishChanged) }
  }, [idea.id, idea.entryId])
  return <div className="plan-idea-action">
    {showTitle && <span>{idea.title}</span>}
    <button type="button" className="text-button plan-idea-delete" disabled={isDeleted} aria-haspopup="dialog"
      onClick={() => setConfirm(true)}>{isDeleted ? noun + '已删除' : '删除这条' + noun}</button>
    {confirm && !isDeleted && <DeleteIdeaDialog idea={idea} onClose={() => setConfirm(false)} />}
  </div>
}

function DeleteIdeaDialog({ idea, onClose }: { idea: ActionSource; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const pending = useRef(false)
  const alive = useRef(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const titleId = useId(), descriptionId = useId()
  const noun = idea.entryId ? '愿望' : '灵感'
  useEffect(() => {
    alive.current = true
    const element = dialog.current!
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    if (typeof element.showModal === 'function') element.showModal()
    else element.setAttribute('open', '')
    cancel.current?.focus({ preventScroll: true })
    return () => {
      alive.current = false
      if (typeof element.close === 'function') element.close()
      document.body.style.overflow = overflow
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true })
    }
  }, [])
  async function remove() {
    if (pending.current) return
    pending.current = true
    setBusy(true); setError('')
    try {
      if (idea.entryId) await deleteWish(idea.entryId)
      else await deleteIdea(idea.id)
      if (alive.current) onClose()
    } catch (error) {
      if (alive.current) setError((error instanceof Error ? error.message : '删除失败。') + ' 请重试删除。')
    } finally {
      pending.current = false
      if (alive.current) setBusy(false)
    }
  }
  return createPortal(<dialog ref={dialog} className="idea-delete-dialog" aria-modal="true" aria-labelledby={titleId}
    aria-describedby={descriptionId} aria-busy={busy}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); if (!pending.current) onClose() }}
    onKeyDown={event => {
      event.stopPropagation()
      if (event.key === 'Escape') { event.preventDefault(); if (!pending.current) onClose() }
      if (event.key !== 'Tab') return
      const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
      const first = buttons[0], last = buttons.at(-1)
      if (!first) { event.preventDefault(); return }
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }}>
    <h2 id={titleId}>删除这条{noun}？</h2>
    <p className="idea-delete-title">{idea.title}</p>
    <p id={descriptionId}>{idea.entryId ? '将从愿望列表删除这条愿望及其关联灵感。' : '将从灵感库删除这条灵感；如有对应的输入愿望，也会从愿望列表移除。'}删除后无法恢复。当前计划和对话内容会保留。</p>
    {error && <p className="error-message" role="alert">{error}</p>}
    <div className="form-actions">
      <button ref={cancel} type="button" className="text-button" disabled={busy} onClick={onClose}>取消</button>
      <button type="button" className="text-button plan-idea-delete" disabled={busy} onClick={() => { void remove() }}>{busy ? '正在删除…' : '删除'}</button>
    </div>
  </dialog>, document.body)
}
