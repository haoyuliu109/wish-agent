import { useEffect, useRef, useState, type FormEvent } from 'react'
import { emptyProfile, normalizeProfile, profileKeys, type ProfileKey, type ProfileSnapshot, type User } from '../shared/types.ts'
import { api, ApiError } from './api.ts'
import { ProfileFields } from './ProfileFields.tsx'

export function ProfileEditor({ user, onSaved, onClose, onExpired }: {
  user: User; onSaved: (user: User) => void; onClose: () => void; onExpired: () => void
}) {
  const [profile, setProfile] = useState(() => normalizeProfile(user.profile))
  const [snapshot, setSnapshot] = useState<ProfileSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [reload, setReload] = useState(0)
  const [conflicted, setConflicted] = useState(false)
  const [confirm, setConfirm] = useState<'refresh' | 'clear' | null>(null)
  const expired = useRef(onExpired)
  useEffect(() => { expired.current = onExpired }, [onExpired])
  useEffect(() => {
    let active = true
    const controller = new AbortController()
    api<ProfileSnapshot>('/me/profile', { signal: controller.signal }).then(result => {
      if (!active) return
      setSnapshot(result); setProfile(result.profile); setConflicted(false)
    }).catch(error => {
      if (!active) return
      if (error instanceof ApiError && error.status === 401) expired.current()
      else setError(error instanceof Error ? error.message : '画像读取失败。')
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false; controller.abort() }
  }, [reload, user.id])
  const dirty = snapshot && profileKeys.some(key => profile[key] !== snapshot.profile[key])
  const limits = Object.fromEntries(profileKeys.map(key => [key, Math.max(1000, snapshot?.profile[key].length ?? profile[key].length)])) as Record<ProfileKey, number>
  function refresh() {
    setConfirm(null); setLoading(true); setError(''); setNotice(''); setReload(value => value + 1)
  }
  function failed(error: unknown) {
    if (error instanceof ApiError && error.status === 401) onExpired()
    else {
      if (error instanceof ApiError && error.status === 409) setConflicted(true)
      setError(error instanceof Error ? error.message : '画像操作失败。')
    }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending || loading || !snapshot || conflicted) return
    setPending(true); setError(''); setNotice('')
    const changes = Object.fromEntries(profileKeys.filter(key => profile[key] !== snapshot.profile[key]).map(key => [key, profile[key]]))
    try {
      const result = await api<ProfileSnapshot>('/me/profile/update', { method: 'POST', body: { profile: changes, revision: snapshot.revision } })
      setSnapshot(result); setProfile(result.profile); setNotice('画像已保存，下一次生成计划时生效。')
      onSaved({ ...user, profile: result.profile })
    } catch (error) { failed(error) } finally { setPending(false) }
  }
  async function clear() {
    if (pending) return
    setPending(true); setError(''); setNotice('')
    try {
      await api<void>('/me/profile/delete', { method: 'POST', body: {} })
      const blank = emptyProfile()
      setProfile(blank); setSnapshot(null); setConfirm(null); setConflicted(false)
      onSaved({ ...user, profile: blank })
      setNotice('画像已清空，历史计划正文保留。')
      setLoading(true); setReload(value => value + 1)
    } catch (error) { failed(error) } finally { setPending(false) }
  }
  return <section className="auth-card profile-editor" aria-labelledby="profile-title" aria-busy={loading || pending}>
    <div className="view-section-heading"><h2 id="profile-title">个人画像</h2>
      <button type="button" className="text-button" onClick={onClose} disabled={pending}>关闭画像</button></div>
    <p className="form-description">你填写的内容和系统自动整理的信息都保存在这里，生成计划时参考。各项都可以留空。</p>
    {loading && <p role="status">正在读取个人画像…</p>}
    <form onSubmit={submit}>
      <ProfileFields value={profile} onChange={setProfile} disabled={pending || loading} prefix="edit-" metadata={snapshot?.fields} limits={limits} />
      {error && <p role="alert" className="error-message">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <div className="form-actions">
        <button type="submit" className="submit-button" disabled={pending || loading || !snapshot || conflicted}>{pending ? '正在处理…' : '保存画像'}</button>
        <button type="button" className="text-button" disabled={pending || loading} onClick={() => dirty ? setConfirm('refresh') : refresh()}>刷新画像</button>
        <button type="button" className="text-button" disabled={pending || loading} onClick={() => setConfirm('clear')}>清空全部画像</button>
      </div>
    </form>
    {confirm && <div className="profile-confirm" role="group" aria-label={confirm === 'clear' ? '确认清空画像' : '确认刷新画像'}>
      <p>{confirm === 'clear' ? '确认清空全部画像？未保存的编辑也会清除，历史计划正文会保留。' : '刷新会替换尚未保存的编辑，请先保留需要的内容。确认刷新？'}</p>
      <button type="button" className="text-button" disabled={pending} onClick={() => { if (confirm === 'clear') void clear(); else refresh() }}>{confirm === 'clear' ? '确认清空' : '确认刷新'}</button>
      <button type="button" className="text-button" disabled={pending} onClick={() => setConfirm(null)}>保留编辑</button>
    </div>}
  </section>
}
