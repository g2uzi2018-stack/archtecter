export const LEVELS = ['DEBUG', 'INFO', 'WARN', 'ERROR', 'FATAL'] as const
export type Level = typeof LEVELS[number]

export interface Location {
  file: string
  offset: number
}

export interface LogEvent {
  id: string
  time: number
  level: Level
  module: string
  summary: string
  params: Record<string, string>
  detail: string[]
  raw: string
  source: Location
}

export interface UnparsedLine {
  id: string
  time: number
  raw: string
  source: Location
}

const header = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)(?:\.(\d{3}))? \[(DEBUG|INFO|WARN|ERROR|FATAL)\] \[([^\]\r\n]+)\][ \t]+(.+)$/
const parameter = /(?:^|[ \t]+)([A-Za-z_][A-Za-z0-9_]*)=("(?:[^"\\]|\\.)*"|[^\s"]+)(?=$|[ \t])/g

function timestamp(date: string, clock: string, millis: string, timezone?: string) {
  const iso = `${date}T${clock}.${millis}`
  const utc = new Date(iso + 'Z')
  if (!Number.isFinite(+utc) || utc.toISOString().slice(0, 23) !== iso) return NaN
  return Date.parse(iso + (timezone ?? ''))
}

function splitBody(body: string) {
  const parameters: [string, string][] = []
  let end = body.length
  for (const token of [...body.matchAll(parameter)].reverse()) {
    const after = token.index + token[0].length
    if (body.slice(after, end).trim()) break
    const value = token[2].startsWith('"')
      ? token[2].slice(1, -1).replace(/\\(["\\])/g, '$1')
      : token[2]
    parameters.push([token[1], value])
    end = token.index
  }
  return { summary: body.slice(0, end).trim(), params: Object.fromEntries(parameters.reverse()) }
}

export function parseLine(raw: string, timezone?: string): { kind: 'record'; event: Omit<LogEvent, 'id' | 'source'> } | { kind: 'continuation' | 'unparsed'; raw: string } {
  const match = header.exec(raw)
  if (match) {
    const [, date, clock, millis = '000', level, module, body] = match
    const time = timestamp(date, clock, millis, timezone)
    if (Number.isFinite(time)) {
      return { kind: 'record', event: { time, level: level as Level, module, ...splitBody(body.trimEnd()), detail: [], raw } }
    }
  }
  return { kind: /^[ \t]/.test(raw) ? 'continuation' : 'unparsed', raw }
}

export function compareEvents(a: LogEvent, b: LogEvent) {
  const byTime = a.time - b.time
  if (byTime) return byTime
  if (a.source.file !== b.source.file) return a.source.file < b.source.file ? -1 : 1
  return a.source.offset - b.source.offset
}

export const isError = (event: LogEvent) => event.level === 'ERROR' || event.level === 'FATAL'
export const isAttention = (event: LogEvent) => event.level === 'WARN' || isError(event)

export function formatParams(params: LogEvent['params']) {
  return Object.entries(params).map(([key, value]) => `${key}=${/[\s"\\]/.test(value) || !value ? JSON.stringify(value) : value}`).join(' ')
}

export function clockText(event: LogEvent) {
  return event.raw.slice(11, 19)
}
