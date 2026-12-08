export function parseDuration(value: string): number | undefined {
  const match = /^(\d+)([smh])$/.exec(value)
  if (!match) return
  const multiplier = { s: 1_000, m: 60_000, h: 3_600_000 }[match[2] as 's' | 'm' | 'h']
  const duration = Number(match[1]) * multiplier
  return duration > 0 && Number.isSafeInteger(duration) ? duration : undefined
}

export const DEFAULT_WINDOWS = { recent: 300_000, active: 30_000 }
