import { useState, type FormEvent } from 'react'
import { emptyProfile, type User } from '../shared/types.ts'
import { api } from './api.ts'
import { ProfileFields } from './ProfileFields.tsx'

export function AuthForm({ onAuthenticated, notice }: { onAuthenticated: (user: User) => void; notice: string }) {
  const [register, setRegister] = useState(true)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [profile, setProfile] = useState(emptyProfile)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    setPending(true)
    setError('')
    try {
      const result = await api<{ user: User }>('/auth/' + (register ? 'register' : 'login'), {
        method: 'POST', body: { username, password, ...(register ? { profile } : {}) },
      })
      setPassword('')
      onAuthenticated(result.user)
    } catch (error) { setError(error instanceof Error ? error.message : '暂时无法完成操作。') }
    finally { setPending(false) }
  }

  return <section className="auth-card" aria-labelledby="auth-title">
    <div className="mode-switch auth-switch" role="group" aria-label="账号操作">
      <button type="button" aria-pressed={register} disabled={pending} onClick={() => { setRegister(true); setError('') }}>注册</button>
      <button type="button" aria-pressed={!register} disabled={pending} onClick={() => { setRegister(false); setError('') }}>登录</button>
    </div>
    <h2 id="auth-title">{register ? '创建你的愿望收集箱' : '欢迎回来'}</h2>
    <p className="form-description">{register ? '从一个账号开始，让想做的事有地方安放。' : '登录后，继续记录想做的事与此刻的情境。'}</p>
    {notice && <p role="status" className="notice">{notice}</p>}
    <form onSubmit={submit}>
      <fieldset className="credentials" disabled={pending}>
        <legend className="sr-only">账号密码</legend>
        <label htmlFor="auth-username">账号
          <input id="auth-username" name="username" autoComplete="username" required minLength={3} maxLength={32}
            value={username} onChange={event => setUsername(event.target.value)} placeholder="3–32 位，不区分大小写" />
        </label>
        <label htmlFor="auth-password">密码
          <input id="auth-password" name="password" type="password" autoComplete={register ? 'new-password' : 'current-password'}
            required minLength={8} maxLength={128} value={password} onChange={event => setPassword(event.target.value)} placeholder="8–128 位" />
        </label>
      </fieldset>
      {register && <ProfileFields value={profile} onChange={setProfile} disabled={pending} prefix="register-" />}
      {error && <p className="error-message" role="alert">{error}</p>}
      <button className="submit-button auth-submit" type="submit" disabled={pending}>
        {pending ? '正在处理…' : register ? '注册并开始' : '登录'}<span aria-hidden="true">↗</span>
      </button>
    </form>
  </section>
}
