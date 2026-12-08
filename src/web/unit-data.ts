import type { Unit } from '../shared/architecture.js'
import { deriveHealth } from '../shared/health.js'
import { useLive } from './live.js'
import type { LogEvent } from '../shared/log.js'

const noEvents: LogEvent[] = []

export function useUnitData(unit: Unit) {
  const data = useLive(state => state.snapshot?.units[unit.id])
  const sources = useLive(state => state.snapshot?.sources)
  const now = useLive(state => state.now)
  const status = useLive(state => state.status)
  const windows = useLive(state => state.snapshot?.windows)
  const events = data?.events ?? noEvents
  const health = deriveHealth(unit, events, now, {
    connected: status === 'connected',
    sourceReadable: sources?.root === 'readable' && !sources.unreadable.includes(unit.id),
    incomplete: (sources?.incompleteUntil[unit.id] ?? 0) > now,
    facts: data?.facts,
    windows,
  })
  return { events, health, data, now, active: windows?.active ?? 30_000 }
}
