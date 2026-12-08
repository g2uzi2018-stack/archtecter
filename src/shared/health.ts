import type { Unit } from './architecture.js'
import { DEFAULT_WINDOWS, parseDuration } from './duration.js'
import { clockText, compareEvents, isError, type LogEvent } from './log.js'

export const FUTURE_TOLERANCE = 5_000
export const HEALTH_LABELS = {
  offline: '展示断开', unknown: '未知', waiting: '等待', error: '错误', stale: '过期',
  warning: '警告', normal: '正常', active: '活跃', idle: '空闲',
}
export type HealthKey = keyof typeof HEALTH_LABELS
export interface Health { key: HealthKey; label: string; reason: string }
export interface MetricReading { value: string; time: number; date: string }
export interface EventFacts {
  firstTime?: number
  heartbeat?: LogEvent
  readings: Record<string, MetricReading>
}
interface HealthOptions {
  connected?: boolean
  sourceReadable?: boolean
  incomplete?: boolean
  facts?: EventFacts
  windows?: typeof DEFAULT_WINDOWS
}

export function ageText(time: number, now: number, date?: string): string {
  const seconds = Math.max(0, Math.floor((now - time) / 1_000))
  if (!seconds) return '刚刚'
  if (seconds < 60) return `${seconds} 秒前`
  if (seconds < 3_600) return `${Math.floor(seconds / 60)} 分钟前`
  if (seconds < 86_400) return `${Math.floor(seconds / 3_600)} 小时前`
  return date ?? new Date(time).toLocaleDateString('zh-CN')
}

export function isHeartbeat(unit: Unit, event: LogEvent) {
  const heartbeat = unit.heartbeat
  return Boolean(heartbeat && (!heartbeat.module || event.module === heartbeat.module) && event.summary.startsWith(heartbeat.match))
}

export function readMetrics(unit: Unit, events: LogEvent[], now: number): Record<string, MetricReading> {
  const sorted = events.filter(event => unit.logs.includes(event.module) && event.time <= now + FUTURE_TOLERANCE).sort(compareEvents)
  return Object.fromEntries(unit.metrics.flatMap((metric, index) => {
    const event = sorted.findLast(event => Object.hasOwn(event.params, metric.key) && (!metric.match || event.summary.startsWith(metric.match)))
    return event ? [[index, { value: event.params[metric.key], time: event.time, date: event.raw.slice(0, 10) }]] : []
  }))
}

export function deriveHealth(unit: Unit, events: LogEvent[], now: number, {
  connected = true, sourceReadable = true, incomplete = false, facts, windows = DEFAULT_WINDOWS,
}: HealthOptions = {}): Health {
  if (!connected) return { key: 'offline', label: '数据已暂停', reason: '展示断开 · 数据已暂停' }
  if (!unit.logs.length || !sourceReadable) {
    return { key: 'unknown', label: '无日志来源', reason: unit.logs.length ? '该单元的日志来源不可读' : '未配置日志模块' }
  }

  const candidates = events.filter(event => unit.logs.includes(event.module))
  const future = candidates.some(event => event.time > now + FUTURE_TOLERANCE)
  const sorted = candidates.filter(event => event.time <= now + FUTURE_TOLERANCE).sort(compareEvents)
  const latest = sorted.at(-1)
  const result = (key: HealthKey, label: string, reason: string): Health => ({
    key, label, reason: [reason, incomplete && '回读未覆盖完整窗口', future && '日志时间异常，检查时区或时钟'].filter(Boolean).join('。'),
  })
  if (!latest) return result('waiting', '等待首条记录', '被跟踪的文件中没有该单元的记录')

  const first = Math.min(sorted[0].time, facts?.firstTime ?? Infinity)
  const heartbeat = unit.heartbeat
  const period = heartbeat ? parseDuration(heartbeat.every)! : 0
  const lastBeat = sorted.findLast(event => isHeartbeat(unit, event)) ?? facts?.heartbeat
  const overdue = now - (lastBeat?.time ?? first) - period
  const firstReason = heartbeat ? `首条记录 · ${ageText(first, now)}（周期 ${period / 1_000} 秒），尚未收到${heartbeat.match}` : ''
  if (heartbeat && !lastBeat && overdue < 0) return result('waiting', '等待首次汇总', firstReason)

  const diagnostic = (event: LogEvent) => `${clockText(event)} ${event.level} ${event.summary}`
  const windowText = windows.recent % 60_000 === 0 ? `${windows.recent / 60_000} 分钟` : `${windows.recent / 1_000} 秒`
  const recent = sorted.filter(event => now - event.time <= windows.recent)
  const error = recent.findLast(isError)
  if (error) return result('error', `近 ${windowText}有错误`, diagnostic(error))

  const beatReason = lastBeat ? `最近一次${heartbeat!.match} ${ageText(lastBeat.time, now, lastBeat.raw.slice(0, 10))}（周期 ${period / 1_000} 秒）` : firstReason
  if (heartbeat && (overdue > 0 || (!lastBeat && overdue === 0))) {
    return result('stale', `汇总已超时 ${Math.ceil(overdue / 1_000)} 秒`, beatReason)
  }
  const warning = recent.findLast(event => event.level === 'WARN')
  if (warning) return result('warning', `近 ${windowText}有警告`, diagnostic(warning))
  if (lastBeat && !incomplete) return result('normal', '正常', beatReason)
  if (lastBeat) return result('waiting', '等待完整窗口', beatReason)

  const age = ageText(latest.time, now, latest.raw.slice(0, 10))
  if (!heartbeat && now - latest.time <= windows.active) {
    return result('active', '活跃', `最近一条记录 · ${age}（活跃窗口 ${windows.active / 1_000} 秒）`)
  }
  return result('idle', `空闲 · ${age}`, `最近一条记录 · ${age}`)
}

export function retainEvents(events: LogEvent[], now: number, recent: number) {
  const firstRecent = events.findIndex(event => now - event.time <= recent)
  const floor = Math.max(0, events.length - 200)
  return events.slice(firstRecent < 0 ? floor : Math.min(firstRecent, floor))
}
