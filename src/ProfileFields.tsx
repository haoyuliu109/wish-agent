import { type Profile, type ProfileKey, type ProfileSnapshot } from '../shared/types.ts'

const fields = [
  { key: 'occupation', label: '身份或职业', placeholder: '例如：大学生、产品设计师' },
  { key: 'skills', label: '技能', placeholder: '例如：熟悉 Python，前端刚入门' },
  { key: 'interests', label: '兴趣', placeholder: '例如：编程、摄影、阅读' },
  { key: 'goals', label: '想实现的目标', placeholder: '例如：学 Python，做一个自动整理文件的工具' },
  { key: 'preferences', label: '偏好', placeholder: '例如：喜欢简单的讲解、把任务拆成较小的步骤' },
] as const

export function ProfileFields({ value, onChange, disabled = false, prefix, metadata, limits }: {
  value: Profile; onChange: (value: Profile) => void; disabled?: boolean; prefix: string
  metadata?: ProfileSnapshot['fields']; limits?: Record<ProfileKey, number>
}) {
  return <fieldset className="profile-fields" disabled={disabled}>
    <legend>个人画像 <span>选填，之后可以修改</span></legend>
    <div className={'profile-grid' + (metadata ? ' profile-grid--unified' : '')}>{fields.map(field => <label key={field.key} htmlFor={prefix + field.key}>
      {field.label}
      <textarea id={prefix + field.key} name={field.key} value={value[field.key]} maxLength={limits?.[field.key] ?? 1000}
        placeholder={field.placeholder} rows={metadata ? 4 : 3}
        onChange={event => onChange({ ...value, [field.key]: event.target.value })} />
      {metadata && <span className="profile-field-meta">{metadata[field.key].updatedAt
        ? ({ manual: '手动修改', automatic: '自动整理', migration: '历史资料合并', empty: '尚未填写' }[metadata[field.key].source]) + ' · ' + new Date(metadata[field.key].updatedAt!).toLocaleString('zh-CN')
        : '尚未填写'}</span>}
    </label>)}</div>
  </fieldset>
}
