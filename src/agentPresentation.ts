export function safeLink(value: string) {
  try {
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : ''
  } catch { return '' }
}

export const agentStatusLabels = { not_connected: '待接入', queued: '排队中', running: '准备中', waiting_user: '等待回答', ready: '准备完成', failed: '准备中断', cancelled: '已取消' }
