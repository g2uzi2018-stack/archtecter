import { appendFileSync, closeSync, constants, fstatSync, mkdirSync, openSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import type { Level } from '../shared/log.js'

const ownRoot = realpathSync(fileURLToPath(new URL('../../', import.meta.url)))
let reportedFailure = false
const pad = (value: number, width = 2) => String(value).padStart(width, '0')

export function localDate(now: Date) {
  return `${pad(now.getFullYear(), 4)}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

export function logDay(now: number, timezone?: string) {
  if (!timezone) return localDate(new Date(now))
  const sign = timezone[0] === '-' ? -1 : 1
  const minutes = Number(timezone.slice(1, 3)) * 60 + Number(timezone.slice(4))
  return new Date(now + sign * minutes * 60_000).toISOString().slice(0, 10)
}

export function selflog(module: 'loader' | 'tailer' | 'stream' | 'http', level: Level, message: string) {
  const now = new Date()
  const date = localDate(now)
  const clock = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}`
  const log = resolve(ownRoot, 'log')
  const directory = resolve(log, date)
  try {
    // Check each directory before creating the next one, including when log/ is a symlink.
    for (const folder of [log, directory]) {
      mkdirSync(folder, { recursive: true })
      if (realpathSync(folder) !== folder) throw new Error('自有日志路径位于仓库外')
    }
    const file = openSync(resolve(directory, `log_${module}.log`), appendFlags)
    try {
      const info = fstatSync(file)
      if (!info.isFile() || info.nlink !== 1) throw new Error('自有日志路径须指向仓库内单独的普通文件')
      appendFileSync(file, `${date} ${clock} [${level}] [${module}] ${message.replace(/[\r\n]/g, ' ')}\n`)
    } finally {
      closeSync(file)
    }
  } catch (error) {
    if (!reportedFailure) process.stderr.write(`无法写入 archtecter 自有日志：${String(error)}\n`)
    reportedFailure = true
  }
}

const appendFlags = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK
