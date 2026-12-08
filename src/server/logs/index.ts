import { readdir, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { Architecture, Unit } from '../../shared/architecture.js'
import { FUTURE_TOLERANCE, isHeartbeat, retainEvents } from '../../shared/health.js'
import { compareEvents, type LogEvent, type UnparsedLine } from '../../shared/log.js'
import { emptySources, mergeEvents, retainDiagnostics, type Diagnostics, type SourceStatus, type UnitEvents } from '../../shared/protocol.js'
import { missing, OutsideProject, projectPath, requireReadable } from '../paths.js'
import { logDay, selflog } from '../selflog.js'
import { LogFile } from './file.js'

const DAY = 86_400_000
const DATE = /^\d{4}-\d\d-\d\d$/
const LOG = /^log_.+\.log$/

interface FileFacts {
  firstTime: number
  heartbeat?: LogEvent
  readings: Map<number, LogEvent>
}

export class LogTracker {
  readonly units: Record<string, UnitEvents>
  readonly diagnostics: Record<string, Diagnostics> = Object.create(null)
  sources: SourceStatus = emptySources()
  fileCount = 0
  readonly moduleEvents = new Map<string, LogEvent[]>()
  private readonly files = new Map<string, LogFile>()
  private readonly reported = new Set<string>()
  private readonly unreadable = new Set<string>()
  private readonly unknown = new Set<string>()
  private readonly latestByFile = new Map<string, LogEvent>()
  private readonly futureByFile = new Map<string, string>()
  private readonly moduleUnits = new Map<string, Unit>()
  private readonly unitDefinitions: Map<string, Unit>
  private readonly pending = new Map<string, Map<string, LogEvent>>()
  private readonly pendingDiagnostics = new Map<string, Diagnostics>()
  private readonly factSources = new Map<string, Map<string, FileFacts>>()
  private reset = false
  private latest = -Infinity
  private readonly incomplete = new Map<string, number>()
  private sample = { lines: 0, unparsed: 0 }
  private lastFull = -Infinity
  private lastDiscover = -Infinity
  private lastPoll = -Infinity

  constructor(private root: string, private architecture: Architecture, private recent: number, private report = true, private signal?: AbortSignal) {
    const units = architecture.units.filter(unit => unit.kind === 'unit')
    this.units = Object.fromEntries(units.map(unit => [unit.id, { events: [], facts: { readings: {} } }]))
    this.unitDefinitions = new Map(units.map(unit => [unit.id, unit]))
    for (const unit of units) for (const module of unit.logs) this.moduleUnits.set(module, unit)
  }

  async start(now: number) {
    await this.discover(now, true)
    if (this.signal?.aborted) return
    if (this.report) selflog('tailer', 'INFO', `开始跟踪 files=${this.files.size}`)
    await this.poll(now, true)
    if (this.report && !this.signal?.aborted) this.summary()
  }

  async tick(now: number) {
    if (now - this.lastDiscover >= 1_000) await this.discover(now, now - this.lastFull >= 30_000)
    if (now - this.lastPoll >= 500) await this.poll(now)
  }

  summary() {
    selflog('tailer', 'INFO', `跟踪汇总 files=${this.fileCount} lines=${this.sample.lines} unparsed=${this.sample.unparsed}`)
    this.sample = { lines: 0, unparsed: 0 }
  }

  drain() {
    const units: Record<string, UnitEvents> = Object.fromEntries([...this.pending].map(([id, events]) => [id, {
      events: [...events.values()], facts: this.units[id].facts,
    }]))
    const diagnostics = Object.fromEntries(this.pendingDiagnostics)
    const reset = this.reset
    const latest = this.latest
    const eventCount = Array.from(this.pending.values()).reduce((total, items) => total + items.size, 0)
    this.pending.clear()
    this.pendingDiagnostics.clear()
    this.reset = false
    this.latest = -Infinity
    return { units, diagnostics, eventCount, reset, latest }
  }

  private async list(reference: string) {
    const path = await projectPath(this.root, reference)
    const info = await stat(path)
    if (!info.isDirectory()) throw new Error('路径不是目录')
    requireReadable(info, true)
    return readdir(path)
  }

  private reportFile(file: string, error: unknown) {
    const outside = error instanceof OutsideProject
    const key = `${outside ? 'outside' : 'unreadable'}:${file}`
    if (!this.report || this.reported.has(key)) return
    this.reported.add(key)
    selflog('tailer', 'WARN', `${outside ? '跳过项目外文件' : '日志不可读'} file=${JSON.stringify(file)}`)
  }

  private async discover(now: number, all: boolean) {
    this.lastDiscover = now
    if (all) this.lastFull = now
    const log = this.architecture.log.root
    let directories: string[]
    try {
      directories = (await this.list(log)).filter(name => DATE.test(name))
      this.sources.root = 'readable'
    } catch (error) {
      this.sources.root = missing(error) ? 'missing' : 'unreadable'
      if (!missing(error)) this.reportFile(log, error)
      this.fileCount = 0
      return
    }
    const today = logDay(now, this.architecture.log.timezone)
    const yesterday = new Date(Date.parse(today) - DAY).toISOString().slice(0, 10)
    for (const day of directories) {
      if (this.signal?.aborted) return
      if (!all && day !== today && day !== yesterday) continue
      const folder = join(log, day)
      let names
      try {
        names = await this.list(folder)
      } catch (error) {
        if (!missing(error)) this.reportFile(folder, error)
        continue
      }
      for (const name of names) {
        if (this.signal?.aborted) return
        if (!LOG.test(name)) continue
        const file = join(folder, name)
        try {
          const info = await stat(await projectPath(this.root, file))
          if (!info.isFile()) continue
          if (info.mtimeMs < now - DAY) {
            this.files.delete(file)
            this.unreadable.delete(file)
            continue
          }
          if (!this.files.has(file)) this.files.set(file, new LogFile(file))
        } catch (error) {
          if (!missing(error)) this.reportFile(file, error)
          if (error instanceof OutsideProject || missing(error)) continue
          if (!this.files.has(file)) this.files.set(file, new LogFile(file))
        }
      }
    }
  }

  private associated(file: string) {
    const observed = this.files.get(file)?.modules ?? new Set<string>()
    const stem = basename(file, '.log').slice(4)
    const inferred = [...this.moduleUnits.keys()].filter(module =>
      stem === module || (stem.startsWith(module) && /^[_.-]\d/.test(stem.slice(module.length))))
      .sort((a, b) => b.length - a.length)[0]
    const modules = inferred ? [...observed, inferred] : [...observed]
    return [...new Set(modules.flatMap(module => this.moduleUnits.get(module)?.id ?? []))]
  }

  private forget(file: string) {
    this.files.delete(file)
    this.unreadable.delete(file)
    this.incomplete.delete(file)
    this.futureByFile.delete(file)
    this.latestByFile.delete(file)
    for (const [id, data] of Object.entries(this.units)) {
      const sources = this.factSources.get(id)
      if (!sources?.delete(file)) continue
      data.events = data.events.filter(event => event.source.file !== file)
      this.updateFacts(id, sources)
      this.reset = true
    }
  }

  private updateFacts(id: string, sources: Map<string, FileFacts>) {
    const facts: UnitEvents['facts'] = { readings: {} }
    const readings = new Map<number, LogEvent>()
    for (const source of sources.values()) {
      facts.firstTime = Math.min(facts.firstTime ?? Infinity, source.firstTime)
      if (source.heartbeat && (!facts.heartbeat || compareEvents(source.heartbeat, facts.heartbeat) >= 0)) {
        facts.heartbeat = source.heartbeat
      }
      for (const [index, event] of source.readings) {
        const previous = readings.get(index)
        if (!previous || compareEvents(previous, event) <= 0) readings.set(index, event)
      }
    }
    for (const [index, event] of readings) {
      const key = this.unitDefinitions.get(id)!.metrics[index].key
      facts.readings[index] = { value: event.params[key], time: event.time, date: event.raw.slice(0, 10) }
    }
    this.units[id].facts = facts
  }

  private async poll(now: number, initial = false) {
    this.lastPoll = now
    if (this.signal?.aborted || this.sources.root !== 'readable') return
    const diagnostics = new Map<string, UnparsedLine[]>()
    const updates = new Map<string, LogEvent[]>()
    for (const [path, file] of this.files) {
      if (this.signal?.aborted) return
      try {
        const update = await file.poll(this.root, now - this.recent, Date.now(), this.architecture.log.timezone, initial, this.signal)
        this.unreadable.delete(path)
        this.reported.delete(`unreadable:${path}`)
        this.reported.delete(`outside:${path}`)
        this.sample.lines += update.lines
        this.sample.unparsed += update.unparsed.length
        if (update.incomplete) this.incomplete.set(path, now + this.recent)
        for (const event of update.events) {
          if (event.time > now + FUTURE_TOLERANCE || event.id === this.futureByFile.get(path)) {
            if (event.id !== this.futureByFile.get(path)) {
              this.sources.future++
              this.futureByFile.set(path, event.id)
            }
            continue
          }
          const previous = this.latestByFile.get(path)
          if (!previous || compareEvents(event, previous) >= 0) this.latestByFile.set(path, event)
          if (event.source.offset >= update.startOffset) this.latest = Math.max(this.latest, event.time)
          const unit = this.moduleUnits.get(event.module)
          if (!unit) this.unknown.add(event.module)
          if (!this.report) {
            const moduleEvents = this.moduleEvents.get(event.module) ?? []
            moduleEvents.push(event)
            this.moduleEvents.set(event.module, moduleEvents)
          }
          if (unit) {
            const events = updates.get(unit.id) ?? []
            events.push(event)
            updates.set(unit.id, events)
          }
        }
        if (update.unparsed.length) {
          const ids = this.associated(path)
          for (const id of ids.length ? ids : ['']) {
            const lines = diagnostics.get(id) ?? []
            lines.push(...update.unparsed)
            diagnostics.set(id, lines)
          }
        }
      } catch (error) {
        if (missing(error) || error instanceof OutsideProject) {
          this.forget(path)
          if (!missing(error)) this.reportFile(path, error)
        } else {
          this.unreadable.add(path)
          this.reportFile(path, error)
        }
      }
    }

    this.fileCount = this.files.size - this.unreadable.size
    this.sources.unreadable = [...new Set([...this.unreadable].flatMap(file => this.associated(file)))].sort()
    this.sources.unregistered = [...this.unknown].sort()
    let latest: LogEvent | undefined
    for (const event of this.latestByFile.values()) {
      if (!latest || compareEvents(event, latest) > 0) latest = event
    }
    this.sources.latest = latest && { time: latest.time, date: latest.raw.slice(0, 10) }
    this.sources.incompleteUntil = Object.create(null)
    for (const [file, until] of this.incomplete) {
      if (until <= now) {
        this.incomplete.delete(file)
        continue
      }
      const ids = this.associated(file)
      for (const id of ids.length ? ids : this.unitDefinitions.keys()) {
        this.sources.incompleteUntil[id] = Math.max(this.sources.incompleteUntil[id] ?? 0, until)
      }
    }
    for (const [id, entries] of diagnostics) {
      const previous = this.diagnostics[id] ?? { lines: [], count: 0 }
      this.diagnostics[id] = { count: previous.count + entries.length, lines: [...previous.lines, ...entries] }
      const pending = this.pendingDiagnostics.get(id)
      this.pendingDiagnostics.set(id, { count: this.diagnostics[id].count, lines: [...pending?.lines ?? [], ...entries] })
    }
    for (const [id, data] of Object.entries(this.diagnostics)) {
      if (data.lines.length > 200) this.diagnostics[id] = { ...data, lines: retainDiagnostics(data.lines, now, this.recent) }
    }
    for (const [id, data] of Object.entries(this.units)) {
      const events = updates.get(id)
      if (events) {
        const unit = this.unitDefinitions.get(id)!
        data.events = mergeEvents(data.events, events).sort(compareEvents)
        const pending = this.pending.get(id) ?? new Map<string, LogEvent>()
        const sources = this.factSources.get(id) ?? new Map<string, FileFacts>()
        this.factSources.set(id, sources)
        for (const event of events) {
          pending.set(event.id, event)
          const file = event.source.file
          const facts: FileFacts = sources.get(file) ?? { firstTime: event.time, readings: new Map() }
          sources.set(file, facts)
          facts.firstTime = Math.min(event.time, facts.firstTime)
          if (isHeartbeat(unit, event) && (!facts.heartbeat || compareEvents(event, facts.heartbeat) >= 0)) facts.heartbeat = event
          unit.metrics.forEach((metric, index) => {
            if (!Object.hasOwn(event.params, metric.key) || (metric.match && !event.summary.startsWith(metric.match))) return
            const previous = facts.readings.get(index)
            if (!previous || compareEvents(event, previous) >= 0) facts.readings.set(index, event)
          })
        }
        this.updateFacts(id, sources)
        this.pending.set(id, pending)
      }
      data.events = retainEvents(data.events, now, this.recent)
    }
  }
}
