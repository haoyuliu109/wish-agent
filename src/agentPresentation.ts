export function safeLink(value: string) {
  try {
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : ''
  } catch { return '' }
}

export const agentStatusLabels = { not_connected: '待接入', queued: '排队中', running: '准备中', waiting_user: '等待回答', ready: '准备完成', failed: '准备中断', cancelled: '已取消' }
export const preparationLabels = { queued: 'Agent 计划中', running: 'Agent 计划中', ready: '计划已完善并储存',
  waiting_user: '需要补充条件', failed: '计划暂未完善', cancelled: '计划已停止', not_connected: 'Agent 尚未接入' }
