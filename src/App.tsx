import { useCallback, useEffect, useState } from 'react'
import { type User } from '../shared/types.ts'
import { api, ApiError } from './api.ts'
import { AuthForm } from './AuthForm.tsx'
import { ProfileEditor } from './ProfileEditor.tsx'
import { WishWorkspace } from './WishWorkspace.tsx'
import './App.css'

function App() {
  const [user, setUser] = useState<User | null>(null)
  const [checking, setChecking] = useState(true)
  const [bootError, setBootError] = useState('')
  const [retry, setRetry] = useState(0)
  const [authNotice, setAuthNotice] = useState('')
  const [showProfile, setShowProfile] = useState(false)
  const [logoutBusy, setLogoutBusy] = useState(false)
  const [accountError, setAccountError] = useState('')

  useEffect(() => {
    let active = true
    setChecking(true)
    setBootError('')
    api<{ user: User }>('/auth/me').then(result => {
      if (active) setUser(result.user)
    }).catch(error => {
      if (!active) return
      if (error instanceof ApiError && error.status === 401) setUser(null)
      else setBootError(error instanceof Error ? error.message : '无法读取账号。')
    }).finally(() => { if (active) setChecking(false) })
    return () => { active = false }
  }, [retry])

  const userId = user?.id
  const expired = useCallback(() => {
    setUser(previous => previous?.id === userId ? null : previous)
    setShowProfile(false)
    setAuthNotice('登录已过期，请重新登录。')
  }, [userId])

  function authenticated(value: User) {
    setUser(value)
    setShowProfile(false)
    setAuthNotice('')
    setAccountError('')
  }
  async function logout() {
    if (logoutBusy || !user) return
    const expectedId = user.id
    setLogoutBusy(true)
    setAccountError('')
    try {
      await api<void>('/auth/logout', { method: 'POST', body: {} })
      setUser(previous => previous?.id === expectedId ? null : previous)
      setShowProfile(false)
      setAuthNotice('你已退出登录。')
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) expired()
      else setAccountError(error instanceof Error ? error.message : '退出失败，请重试。')
    } finally { setLogoutBusy(false) }
  }

  return <div className="page-shell">
    <header className="site-header">
      <a className="brand" href="./" aria-label="Wish Agent 首页">
        <span className="brand-mark" aria-hidden="true">w<span>·</span></span>
        <span>Wish Agent<small>愿望收集箱</small></span>
      </a>
      {user ? <nav className="account-nav" aria-label="账号">
        <span className="account-name">{user.username}</span>
        <button type="button" className="text-button" aria-expanded={showProfile} onClick={() => setShowProfile(previous => !previous)}>个人画像</button>
        <button type="button" className="text-button" disabled={logoutBusy} onClick={logout}>{logoutBusy ? '正在退出…' : '退出登录'}</button>
      </nav> : <span className="version-tag"><span /> 第一版 · 账号与记录</span>}
    </header>
    <main>
      <section className="intro" aria-labelledby="page-title">
        <p className="eyebrow"><span /> 给「以后」，一个开始的机会</p>
        <h1 id="page-title">{user ? <>想做的事，<br />在合适的时候<span className="title-accent">想起来。</span></> : <>先认识你，<br />再记住你的<span className="title-accent">愿望。</span></>}</h1>
        <p className="intro-copy">{user ? <>先放下一个愿望。等你有了时间、到了某个地方，<br className="desktop-break" />再把它变成眼前可以迈出的一步。</> : '创建账号，保存你的愿望和情境。个人画像可以先留空，之后再补充。'}</p>
      </section>
      {checking ? <p role="status">正在读取账号…</p> : bootError ? <section className="auth-card">
        <p role="alert" className="error-message">{bootError}</p>
        <button className="submit-button" type="button" onClick={() => setRetry(previous => previous + 1)}>重新连接</button>
      </section> : user ? <>
        {accountError && <p className="error-message" role="alert">{accountError}</p>}
        {showProfile && <ProfileEditor key={'profile-' + user.id} user={user} onExpired={expired} onClose={() => setShowProfile(false)}
          onSaved={updated => { setUser(previous => previous?.id === updated.id ? updated : previous); setShowProfile(false) }} />}
        <WishWorkspace key={'workspace-' + user.id} onExpired={expired} />
      </> : <AuthForm onAuthenticated={authenticated} notice={authNotice} />}
      <section className="future-flow" aria-label="产品计划中的工作流程">
        <div className="flow-heading"><span>从想法，到行动</span><span>计划中的体验</span></div>
        <div className="flow-grid">
          <article><span className="step-number">01</span><h2>随手记下</h2><p>想学的技能，想买的东西。<br />不必现在就有完整计划。</p></article>
          <article><span className="step-number">02</span><h2>等一个时机</h2><p>一个小时的空闲，一次出行。<br />说说你现在能做什么。</p></article>
          <article><span className="step-number">03</span><h2>迈出一小步</h2><p>找回相关愿望，挑一个。<br />带着行动包开始。</p></article>
        </div>
      </section>
    </main>
    <footer><span>Wish Agent</span><span>让愿望，有下文。</span></footer>
  </div>
}

export default App
