import type { WishBatch, WishProgress, WishStepStatus } from '../shared/types.ts'

const labels: Record<keyof WishProgress, Record<WishStepStatus, string>> = {
  save: { pending: '正在保存愿望…', running: '正在保存愿望…', done: '愿望已保存', failed: '愿望保存失败', skipped: '愿望未保存' },
  split: { pending: 'Agent 等待拆分…', running: 'Agent 正在拆分…', done: 'Agent 已拆分', failed: 'Agent 拆分失败', skipped: 'Agent 拆分未执行' },
  plan: { pending: 'Agent 等待生成计划…', running: 'Agent 正在生成计划…', done: 'Agent 已生成计划', failed: 'Agent 生成计划失败', skipped: 'Agent 生成计划未执行' },
  profile: { pending: 'Agent 等待处理画像…', running: 'Agent 正在处理画像…', done: 'Agent 已处理画像', failed: 'Agent 处理画像失败', skipped: 'Agent 处理画像未执行' },
}

export function WishBatches({ batch, saving, failed, loading, onRetryProfile, retrying = false, retryError = '' }: {
  batch: WishBatch | null; saving: boolean; failed: boolean; loading: boolean
  onRetryProfile?: () => void; retrying?: boolean; retryError?: string
}) {
  if (!batch && !saving && !failed && !loading) return null
  const ideaCount = batch?.entries?.filter(entry => entry.isIdea && entry.ideaId).length ?? 0
  const steps: WishProgress = saving ? { save: 'running', split: 'pending', plan: 'pending', profile: 'pending' }
    : failed ? { save: 'failed', split: 'skipped', plan: 'skipped', profile: 'skipped' }
    : batch?.steps ?? { save: 'pending', split: 'pending', plan: 'pending', profile: 'pending' }
  return <section className="wish-batches" aria-label="本次愿望处理状态" aria-live="polite" aria-busy={saving || loading || batch?.processing || false}>
    <article className="wish-batch">
      {(Object.keys(labels) as (keyof WishProgress)[]).map(key => <p key={key} data-step={key} data-state={steps[key]}>
        {loading && !batch ? key === 'save' ? '正在读取愿望状态…' : labels[key].pending : labels[key][steps[key]]}
        {key === 'save' && !saving && ideaCount > 0 && <a className="text-button wish-ideas-link" href="#/ideas">查看灵感图谱（{ideaCount}）</a>}
      </p>)}
    </article>
    {!saving && batch?.steps.profile === 'failed' && <>
      {batch.memoryError && <p className="error-message" role="alert">{batch.memoryError}</p>}
      {onRetryProfile && <button type="button" className="text-button" disabled={retrying || loading}
        onClick={onRetryProfile}>{retrying ? '正在重试画像…' : '重试画像'}</button>}
    </>}
    {retryError && <p className="error-message" role="alert">{retryError}</p>}
  </section>
}
