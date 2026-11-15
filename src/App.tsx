import { useState, type FormEvent } from 'react'
import './App.css'

type Mode = 'input' | 'output'
type Entry = { id: number; mode: Mode; text: string }

const modes = {
  input: {
    label: '输入', subtitle: '记下一个愿望',
    placeholder: '有没有一件，你一直想做的事？',
    examples: ['我想零基础学 Python，做一个自动整理文件的小工具', '我想买一个适合日常通勤的新包'],
    action: '记下愿望',
  },
  output: {
    label: '输出', subtitle: '说说此刻的你',
    placeholder: '你现在有多少时间，或者准备去哪里？',
    examples: ['我现在有一个小时空闲，可以做点事', '我准备去商场逛一逛'],
    action: '暂存当前情境',
  },
}

function App() {
  const [mode, setMode] = useState<Mode>('input')
  const [drafts, setDrafts] = useState<Record<Mode, string>>({ input: '', output: '' })
  const [entries, setEntries] = useState<Entry[]>([])
  const [notice, setNotice] = useState('')
  const current = modes[mode]

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const text = drafts[mode].trim()
    if (!text) return
    setEntries(previous => [...previous, { id: previous.length + 1, mode, text }])
    setDrafts(previous => ({ ...previous, [mode]: '' }))
    setNotice(mode === 'input'
      ? '愿望已暂存在本页。Agent 尚未接入，暂不进行调研。'
      : '情境已暂存在本页。Agent 尚未接入，暂不生成行动包。')
  }

  return (
    <div className="page-shell">
      <header className="site-header">
        <a className="brand" href="./" aria-label="Wish Agent 首页">
          <span className="brand-mark" aria-hidden="true">w<span>·</span></span>
          <span>Wish Agent<small>愿望收集箱</small></span>
        </a>
        <span className="version-tag"><span /> 第一版 · 基础骨架</span>
      </header>
      <main>
        <section className="intro" aria-labelledby="page-title">
          <p className="eyebrow"><span /> 给「以后」，一个开始的机会</p>
          <h1 id="page-title">想做的事，<br />在合适的时候<span className="title-accent">想起来。</span></h1>
          <p className="intro-copy">先放下一个愿望。等你有了时间、到了某个地方，<br className="desktop-break" />再把它变成眼前可以迈出的一步。</p>
        </section>
        <section className="workspace" aria-label="愿望与情境对话框">
          <div className="workspace-top">
            <div className="mode-switch" role="group" aria-label="对话模式">
              {(['input', 'output'] as const).map(value => (
                <button key={value} type="button" aria-pressed={mode === value}
                  onClick={() => { setMode(value); setNotice('') }}>
                  <span aria-hidden="true">{value === 'input' ? '＋' : '↗'}</span> {modes[value].label}
                </button>
              ))}
            </div>
            <span className="workspace-hint">{current.subtitle}</span>
          </div>
          <form onSubmit={submit}>
            <label htmlFor="wish-message" className="sr-only">{current.subtitle}</label>
            <textarea id="wish-message" value={drafts[mode]} maxLength={2000}
              onChange={event => setDrafts(previous => ({ ...previous, [mode]: event.target.value }))}
              placeholder={current.placeholder} aria-describedby="storage-note" />
            <div className="composer-bottom">
              <span className="character-count">{drafts[mode].length} / 2000</span>
              <button className="submit-button" type="submit" disabled={!drafts[mode].trim()}>
                {current.action}<span aria-hidden="true">↗</span>
              </button>
            </div>
          </form>
          <div className="examples">
            <span className="examples-label">试着说</span>
            {current.examples.map(example => (
              <button type="button" key={example}
                onClick={() => setDrafts(previous => ({ ...previous, [mode]: example }))}>{example}<span aria-hidden="true"> ↗</span></button>
            ))}
          </div>
        </section>
        <div className="storage-note" id="storage-note"><span aria-hidden="true">◌</span> 内容仅暂存在当前页面，刷新后清空。Agent、联网搜索和账号功能待接入。</div>
        <p className="notice" role="status">{notice}</p>
        {entries.length > 0 && <section className="entries" aria-labelledby="entries-title">
          <div className="section-heading"><h2 id="entries-title">本页暂存</h2><span>{entries.length} 条</span></div>
          <ol>{entries.map(entry => <li key={entry.id}>
            <span className="entry-type">{entry.mode === 'input' ? '愿望' : '情境'}</span><p>{entry.text}</p>
          </li>)}</ol>
        </section>}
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
  )
}

export default App
