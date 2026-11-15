import { type Profile } from '../shared/types.ts'

const fields = [
  { key: 'occupation', label: '身份或职业', placeholder: '例如：大学生、产品设计师' },
  { key: 'interests', label: '兴趣', placeholder: '例如：编程、摄影、阅读' },
  { key: 'goals', label: '想实现的目标', placeholder: '例如：学 Python，做一个自动整理文件的工具' },
  { key: 'preferences', label: '其他偏好', placeholder: '例如：喜欢短视频教程、通勤包预算 500 元' },
] as const

export function ProfileFields({ value, onChange, disabled = false, prefix }: {
  value: Profile; onChange: (value: Profile) => void; disabled?: boolean; prefix: string
}) {
  return <fieldset className="profile-fields" disabled={disabled}>
    <legend>个人画像 <span>选填，之后可以修改</span></legend>
    <div className="profile-grid">{fields.map(field => <label key={field.key} htmlFor={prefix + field.key}>
      {field.label}
      <textarea id={prefix + field.key} name={field.key} value={value[field.key]} maxLength={1000}
        placeholder={field.placeholder} rows={2}
        onChange={event => onChange({ ...value, [field.key]: event.target.value })} />
    </label>)}</div>
  </fieldset>
}
