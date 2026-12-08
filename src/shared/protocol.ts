import type { Architecture } from './architecture.js'
import type { DEFAULT_WINDOWS } from './duration.js'
import type { EventFacts } from './health.js'
import type { LogEvent, UnparsedLine } from './log.js'

export interface SourceStatus {
  root: 'readable' | 'missing' | 'unreadable'
  unreadable: string[]
  incompleteUntil: Record<string, number>
  unregistered: string[]
  future: number
  latest?: { time: number; date: string }
}

export interface Diagnostics {
  lines: UnparsedLine[]
  count: number
}

export interface UnitEvents {
  events: LogEvent[]
  facts: EventFacts
}

export interface Issue {
  path: string
  message: string
}

export interface Snapshot {
  now: number
  architecture: Architecture | null
  errors: Issue[]
  /** 描述文件位置：项目内 docs/architecture.yaml，或 --describe 指定的路径 */
  description: string
  windows: typeof DEFAULT_WINDOWS
  units: Record<string, UnitEvents>
  diagnostics: Record<string, Diagnostics>
  sources: SourceStatus
}

export interface Delta {
  now: number
  units: Record<string, UnitEvents>
  diagnostics: Record<string, Diagnostics>
  sources?: SourceStatus
  latency: number | null
}

export const emptySources = (): SourceStatus => ({
  root: 'readable', unreadable: [], incompleteUntil: Object.create(null), unregistered: [], future: 0,
})

export function mergeEvents(previous: LogEvent[], changes: LogEvent[]) {
  const events = new Map(previous.map(event => [event.id, event]))
  for (const event of changes) events.set(event.id, event)
  return [...events.values()]
}

export function retainDiagnostics(lines: UnparsedLine[], now: number, recent: number) {
  const firstRecent = lines.findIndex(line => now - line.time <= recent)
  const floor = Math.max(0, lines.length - 200)
  return lines.slice(firstRecent < 0 ? floor : Math.min(firstRecent, floor))
}
