#!/usr/bin/env node
import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { DEFAULT_WINDOWS, parseDuration } from '../shared/duration.js'
import { check } from './describe/check.js'
import { createHttp } from './http/index.js'
import { selflog } from './selflog.js'

async function main() {
  const args = process.argv.slice(2)
  const checking = args[0] === 'check'
  const { values, positionals } = parseArgs({
    args: checking ? args.slice(1) : args,
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      describe: { type: 'string' },
      ...(checking ? {} : {
        host: { type: 'string', default: '127.0.0.1' },
        port: { type: 'string', default: '5177' },
        recent: { type: 'string' }, active: { type: 'string' },
      }),
    },
  })
  if (values.help) {
    console.log('用法：archtecter [项目根目录] [--describe 描述文件] [--host 127.0.0.1] [--port 5177] [--recent 5m] [--active 30s]\n      archtecter check [项目根目录] [--describe 描述文件]\n--describe 缺省时读取 <项目根目录>/docs/architecture.yaml')
    return
  }
  if (positionals.length > 1) throw new Error('只接受一个项目根目录')
  const root = await realpath(positionals[0] ?? '.').catch(() => { throw new Error(`项目根目录不存在或不可读：${positionals[0] ?? '.'}`) })
  const file = typeof values.describe === 'string' ? resolve(values.describe) : undefined
  if (checking) {
    const { errors, warnings } = await check(root, file)
    for (const issue of errors) console.error(`错误 ${issue.path}：${issue.message}`)
    for (const issue of warnings) console.log(`警告 ${issue.path}：${issue.message}`)
    console.log(`${errors.length} 错误，${warnings.length} 警告`)
    if (errors.length) process.exitCode = 1
    return
  }
  const port = Number(values.port)
  const host = String(values.host)
  if (!/^\d+$/.test(String(values.port)) || port < 1 || port > 65_535) throw new Error('端口须在 1～65535 之间')
  if (!host.trim()) throw new Error('监听地址不能为空')
  const windows = { ...DEFAULT_WINDOWS }
  for (const key of ['recent', 'active'] as const) {
    const value = values[key]
    if (typeof value !== 'string') continue
    const duration = parseDuration(value)
    if (duration === undefined) throw new Error(`--${key} 需要带 s、m 或 h 的正整数时长`)
    windows[key] = duration
  }
  const server = createHttp(root, windows, file)
  server.once('error', error => {
    console.error(`服务启动失败：${error.message}`)
    process.exitCode = 1
  })
  server.listen(port, host, () => {
    selflog('http', 'INFO', `服务启动 host=${host} port=${port}`)
    const address = host.includes(':') ? `[${host}]` : host
    console.log(`画板已启动 http://${address}:${port}\n项目目录 ${root}\n描述文件 ${file ?? `${root}/docs/architecture.yaml`}`)
  })
  const stop = () => {
    server.close()
    server.closeAllConnections()
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}

main().catch(error => {
  console.error(`错误：${error.message}`)
  process.exitCode = 1
})
