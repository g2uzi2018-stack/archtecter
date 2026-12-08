import { describe, expect, it } from 'vitest'
import { parseArchitecture, type Unit } from '../src/shared/architecture.js'
import { parseDuration } from '../src/shared/duration.js'
import { deriveHealth, readMetrics, retainEvents } from '../src/shared/health.js'
import { parseLine, type LogEvent } from '../src/shared/log.js'

describe('描述文件与时长', () => {
  it('使用相对 log 根目录，保留显式空 logs，按单元 id 补齐默认模块', () => {
    const result = parseArchitecture({
      version: 1, project: { name: '测试' }, units: [
        { id: 'arm', name: '机械臂', summary: '机械臂控制' },
        { id: 'web', name: '网页', summary: '画板', logs: [] },
      ],
    })
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.log.root).toBe('log')
    expect(result.data.units.map(({ kind, logs }) => ({ kind, logs }))).toEqual([
      { kind: 'unit', logs: ['arm'] }, { kind: 'unit', logs: [] },
    ])
  })

  it.each([['10s', 10_000], ['2m', 120_000], ['1h', 3_600_000]])('解析 %s', (input, time) => {
    expect(parseDuration(input)).toBe(time)
  })

  it.each(['0s', '-1m', '2', '1.5h', '3d', '10ss', '9007199254740991h'])('拒绝 %s', input => {
    expect(parseDuration(input)).toBeUndefined()
  })
})

describe('日志行', () => {
  it('解析毫秒、偏移时区、等号摘要和带空格及转义的值', () => {
    const line = '2026-11-15 14:30:20.123 [INFO] [arm] 比较 x=y 后收到移动任务 task=42 target="home \\"A\\""'
    expect(parseLine(line, '+08:00')).toEqual({ kind: 'record', event: {
      time: Date.parse('2026-11-15T06:30:20.123Z'), level: 'INFO', module: 'arm', summary: '比较 x=y 后收到移动任务',
      params: { task: '42', target: 'home "A"' }, detail: [], raw: line,
    } })
  })

  it('解析省略毫秒、负偏移、重复参数和空值', () => {
    const result = parseLine('2026-11-15 19:30:20 [DEBUG] [arm] 调试 key=旧 key=""', '-05:00')
    expect(result).toMatchObject({ kind: 'record', event: { time: Date.parse('2026-11-16T00:30:20Z'), params: { key: '' } } })
  })

  it('保留续行和不可解析原文，拒绝非法等级和日期', () => {
    for (const raw of ['\t at node()', '    堆栈']) expect(parseLine(raw)).toEqual({ kind: 'continuation', raw })
    for (const raw of ['', '杂项', '2026-11-31 14:30:20 [INFO] [arm] 记录', '2026-10-31 14:30:20 [TRACE] [arm] 记录']) {
      expect(parseLine(raw)).toEqual({ kind: 'unparsed', raw })
    }
  })
})

const now = Date.parse('2026-11-15T06:30:20Z')
const unit: Unit = {
  id: 'arm', kind: 'unit', name: '机械臂', summary: '控制机械臂', logs: ['arm', 'motion'],
  code: [], docs: [], parts: [], metrics: [{ key: 'duration_ms', label: '耗时', match: '移动完成' }],
}
const periodic: Unit = { ...unit, heartbeat: { match: '采集汇总', every: '10s', module: 'motion' } }
let row = 0
function event(age: number, level: LogEvent['level'] = 'INFO', body = '移动任务', module = 'arm'): LogEvent {
  const time = new Date(now - age).toISOString().slice(0, 23).replace('T', ' ')
  const result = parseLine(`${time} [${level}] [${module}] ${body}`, '+00:00')
  if (result.kind !== 'record') throw new Error('格式示例无效')
  return { ...result.event, id: String(++row), source: { file: 'log_arm.log', offset: row } }
}
const beat = (age: number) => event(age, 'INFO', '采集汇总 fps=29.8', 'motion')

describe('状态和读数', () => {
  it('展示断开优先于无来源，未知优先于已有错误', () => {
    const error = [event(0, 'ERROR')]
    expect(deriveHealth({ ...unit, logs: [] }, error, now, { connected: false }).key).toBe('offline')
    expect(deriveHealth({ ...unit, logs: [] }, error, now).label).toBe('无日志来源')
    expect(deriveHealth(unit, error, now, { sourceReadable: false }).key).toBe('unknown')
  })

  it('区分等待首条记录、等待首次汇总，首次周期未满时等待优先于错误', () => {
    expect(deriveHealth(unit, [], now).label).toBe('等待首条记录')
    const result = deriveHealth(periodic, [event(9_000, 'ERROR', '采集汇总')], now)
    expect(result).toMatchObject({ key: 'waiting', label: '等待首次汇总' })
    expect(result.reason).toContain('周期 10 秒')
  })

  it('以五分钟窗口内最近的 ERROR 或 FATAL 为依据，优先于过期和警告', () => {
    const result = deriveHealth(periodic, [event(1_000, 'WARN'), event(2_000, 'FATAL', '反馈超时'), beat(20_000)], now)
    expect(result).toEqual({ key: 'error', label: '近 5 分钟有错误', reason: '06:30:18 FATAL 反馈超时' })
    expect(deriveHealth(unit, [event(300_001, 'ERROR')], now).key).toBe('idle')
  })

  it('心跳过期时优先于警告，从未见心跳时按第一条记录计时', () => {
    expect(deriveHealth(periodic, [beat(12_200), event(100, 'WARN')], now).label).toBe('汇总已超时 3 秒')
    const result = deriveHealth(periodic, [event(100), event(13_000)], now)
    expect(result.key).toBe('stale')
    expect(result.reason).toContain('尚未收到采集汇总')
    expect(deriveHealth(periodic, [event(10_000)], now).key).toBe('stale')
  })

  it('警告优先于正常，且完整窗口和按时心跳共同决定正常', () => {
    expect(deriveHealth(periodic, [beat(0), event(1_000, 'WARN')], now).label).toBe('近 5 分钟有警告')
    expect(deriveHealth(periodic, [beat(10_000)], now)).toMatchObject({ key: 'normal', label: '正常' })
    const incomplete = deriveHealth(periodic, [beat(0)], now, { incomplete: true })
    expect(incomplete.key).toBe('waiting')
    expect(incomplete.reason).toContain('回读未覆盖完整窗口')
  })

  it('无心跳声明时按 30 秒区分活跃与空闲，老记录显示日期', () => {
    expect(deriveHealth(unit, [event(30_000)], now).key).toBe('active')
    expect(deriveHealth(unit, [event(180_000)], now).label).toBe('空闲 · 3 分钟前')
    expect(deriveHealth(unit, [event(86_400_000)], now).label).toBe('空闲 · 2026-11-14')
  })

  it('排除超前五秒以上的记录，按摘要前缀和记录时间提取读数', () => {
    const events = [
      event(-5_001, 'ERROR', '移动完成 duration_ms=4'),
      event(3000, 'INFO', '移动完成 duration_ms=25'),
      event(1000, 'INFO', '复位完成 duration_ms=3'),
      event(2000, 'INFO', '移动完成 duration_ms=24'),
    ]
    expect(deriveHealth(unit, events, now)).toMatchObject({ key: 'active', reason: expect.stringContaining('日志时间异常') })
    expect(readMetrics(unit, events, now)).toEqual({ 0: { value: '24', time: now - 2_000, date: '2026-11-15' } })
  })

  it('保留窗口内所有事件，窗口不足时补到最近 200 条', () => {
    const events = Array.from({ length: 250 }, (_, i) => event(250 - i))
    expect(retainEvents(events, now, 240)).toHaveLength(240)
    expect(retainEvents(events, now, 10)).toEqual(events.slice(-200))
  })
})
