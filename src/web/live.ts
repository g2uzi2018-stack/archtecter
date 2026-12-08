import { useEffect } from 'react'
import { create } from 'zustand'
import { compareEvents } from '../shared/log.js'
import { retainEvents } from '../shared/health.js'
import { mergeEvents, retainDiagnostics, type Delta, type Snapshot } from '../shared/protocol.js'

interface LiveState {
  snapshot?: Snapshot
  status: 'connecting' | 'connected' | 'offline'
  now: number
  delivered?: number
  latency?: number
}

export const useLive = create<LiveState>(() => ({ status: 'connecting', now: Date.now() }))

export function useStream() {
  useEffect(() => {
    let connection: EventSource | undefined
    let lastMessage = performance.now()
    let offset = 0
    let definition = ''
    let clock = 0

    function message(now: number) {
      lastMessage = performance.now()
      offset = now - Date.now()
      useLive.setState({ now, status: 'connected' })
    }

    function connect() {
      connection?.close()
      lastMessage = performance.now()
      const stream = new EventSource('/api/stream')
      connection = stream
      stream.addEventListener('snapshot', event => {
        const snapshot = JSON.parse(event.data) as Snapshot
        const nextDefinition = JSON.stringify(snapshot.architecture)
        const previous = useLive.getState().snapshot
        if (previous && definition === nextDefinition) snapshot.architecture = previous.architecture
        definition = nextDefinition
        message(snapshot.now)
        clock = snapshot.now
        useLive.setState({ snapshot, delivered: undefined, latency: undefined })
      })
      stream.addEventListener('delta', event => {
        const delta = JSON.parse(event.data) as Delta
        const snapshot = useLive.getState().snapshot
        if (!snapshot) return
        message(delta.now)
        const units = { ...snapshot.units }
        for (const [id, changes] of Object.entries(delta.units)) {
          const events = mergeEvents(units[id]?.events ?? [], changes.events).sort(compareEvents)
          units[id] = { events: retainEvents(events, delta.now, snapshot.windows.recent), facts: changes.facts }
        }
        const diagnostics = Object.assign(Object.create(null) as Snapshot['diagnostics'], snapshot.diagnostics)
        for (const [id, changes] of Object.entries(delta.diagnostics)) {
          diagnostics[id] = { count: changes.count, lines: retainDiagnostics([...diagnostics[id]?.lines ?? [], ...changes.lines], delta.now, snapshot.windows.recent) }
        }
        useLive.setState({
          snapshot: { ...snapshot, units, diagnostics, sources: delta.sources ?? snapshot.sources },
          ...(delta.latency === null ? {} : { delivered: delta.now, latency: delta.latency }),
        })
      })
      stream.addEventListener('heartbeat', event => message((JSON.parse(event.data) as { now: number }).now))
      stream.onerror = () => useLive.setState({ status: 'offline' })
    }

    function visibility() {
      if (document.hidden) {
        connection?.close()
        connection = undefined
        if (useLive.getState().snapshot) useLive.setState({ status: 'offline' })
      } else connect()
    }

    const timer = window.setInterval(() => {
      if (document.hidden) return
      const state = useLive.getState()
      if (performance.now() - lastMessage >= 20_000) {
        useLive.setState({ status: 'offline' })
        connect()
      } else if (state.status === 'connected') {
        const now = Date.now() + offset
        if (now - clock >= 1_000) {
          clock = now
          const snapshot = state.snapshot
          if (snapshot) {
            let units: Snapshot['units'] | undefined
            for (const [id, data] of Object.entries(snapshot.units)) {
              if (data.events.length <= 200 || now - data.events[0].time <= snapshot.windows.recent) continue
              const events = retainEvents(data.events, now, snapshot.windows.recent)
              units ??= { ...snapshot.units }
              units[id] = { ...data, events }
            }
            useLive.setState({ now, ...(units ? { snapshot: { ...snapshot, units } } : {}) })
          }
        }
      }
    }, 500)
    document.addEventListener('visibilitychange', visibility)
    if (!document.hidden) connect()
    return () => {
      connection?.close()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [])
}
