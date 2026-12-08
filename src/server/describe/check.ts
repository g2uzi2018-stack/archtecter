import { DEFAULT_WINDOWS } from '../../shared/duration.js'
import { isHeartbeat } from '../../shared/health.js'
import { LogTracker } from '../logs/index.js'
import { loadDescription, type Description } from './index.js'

export async function check(root: string, file?: string): Promise<Description> {
  const result = await loadDescription(root, false, file)
  const { architecture, warnings, errors } = result
  if (architecture) {
    const now = Date.now()
    const logs = new LogTracker(root, architecture, DEFAULT_WINDOWS.recent, false)
    await logs.start(now)
    const recent = (module: string) => (logs.moduleEvents.get(module) ?? []).filter(event => now - event.time <= DEFAULT_WINDOWS.recent)
    for (const unit of architecture.units) {
      if (unit.kind === 'external' || !unit.logs.length) continue
      const path = `units.${unit.id}`
      const events = unit.logs.flatMap(module => {
        const events = recent(module)
        if (!events.length) warnings.push({ path: `${path}.logs`, message: `近期未见日志模块：${module}` })
        return events
      })
      if (unit.heartbeat && !events.some(event => isHeartbeat(unit, event))) {
        warnings.push({ path: `${path}.heartbeat`, message: `近期未见心跳：${unit.heartbeat.match}` })
      }
      for (const metric of unit.metrics) {
        if (!events.some(event => Object.hasOwn(event.params, metric.key) && (!metric.match || event.summary.startsWith(metric.match)))) {
          warnings.push({ path: `${path}.metrics`, message: `近期未见读数参数：${metric.key}` })
        }
      }
    }
    for (const module of logs.sources.unregistered.filter(module => recent(module).length)) {
      warnings.push({ path: 'log', message: `未登记日志模块：${module}` })
    }
  }
  // check 是一次性命令，结果只打印到终端；不写 archtecter 自有日志，避免检查其他项目时污染自我展示。
  return result
}
