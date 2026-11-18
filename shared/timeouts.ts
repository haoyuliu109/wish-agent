// Default wait limits in milliseconds; polling intervals and call budgets are separate.
export const defaultTimeouts = {
  profile: 180000,
  recognition: 180000,
  agent: 600000,
  web: 60000,
  api: 60000,
} as const
