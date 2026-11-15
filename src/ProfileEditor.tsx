import { useState, type FormEvent } from 'react'
import { type User } from '../shared/types.ts'
import { api, ApiError } from './api.ts'
import { ProfileFields } from './ProfileFields.tsx'

export function ProfileEditor({ user, onSaved, onClose, onExpired }: {
  user: User; onSaved: (user: User) => void; onClose: () => void; onExpired: () => void
}) {
  const [profile, setProfile] = useState(user.profile)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    setPending(true)
    setError('')
    try { onSaved((await api<{ user: User }>('/profile', { method: 'PATCH', body: profile })).user) }
    catch (error) {
      if (error instanceof ApiError && error.status === 401) onExpired()
      else setError(error instanceof Error ? error.message : '画像保存失败。')
    } finally { setPending(false) }
  }
  return <section className="auth-card profile-editor" aria-labelledby="profile-title">
    <h2 id="profile-title">修改个人画像</h2>
    <form onSubmit={submit}>
      <ProfileFields value={profile} onChange={setProfile} disabled={pending} prefix="edit-" />
      {error && <p role="alert" className="error-message">{error}</p>}
      <div className="form-actions">
        <button type="submit" className="submit-button" disabled={pending}>{pending ? '正在保存…' : '保存画像'}</button>
        <button type="button" className="text-button" onClick={onClose} disabled={pending}>取消</button>
      </div>
    </form>
  </section>
}
