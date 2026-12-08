import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, readFile, rm, writeFile, appendFile } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { DEFAULT_WINDOWS } from '../src/shared/duration.js'
import type { Delta, Snapshot } from '../src/shared/protocol.js'
import { Stream } from '../src/server/stream/index.js'
import * as ownLog from '../src/server/selflog.js'

class Client extends EventEmitter {
  frames: { name: string; data: string }[] = []
  blocked = false
  // 模拟待发送缓冲：blocked 时视为超过积压上限
  get writableLength() { return this.blocked ? Number.POSITIVE_INFINITY : 0 }
  writeHead = vi.fn()
  flushHeaders = vi.fn()

  write(frame: string) {
    const [event, data] = frame.trimEnd().split('\n')
    this.frames.push({ name: event.slice(7), data: data.slice(6) })
    return !this.blocked
  }

  last<T>(event: string): T | undefined {
    const frame = this.frames.findLast(frame => frame.name === event)
    return frame ? JSON.parse(frame.data) as T : undefined
  }
}

afterEach(() => vi.restoreAllMocks())

it('自我展示的七单元快照和自有日志从实际订阅产生', async () => {
  // 截获自有日志而不写入仓库 log/，避免测试污染正在运行的自我展示。
  const written: string[] = []
  vi.spyOn(ownLog, 'selflog').mockImplementation((module, level, message) => { written.push(`[${level}] [${module}] ${message}`) })
  const root = fileURLToPath(new URL('../', import.meta.url))
  const client = new Client()
  const stream = new Stream(root, DEFAULT_WINDOWS)
  stream.subscribe(client as unknown as ServerResponse)
  try {
    await vi.waitFor(() => expect(client.last<Snapshot>('snapshot')?.architecture?.units.map(unit => unit.id)).toEqual([
      'loader', 'tailer', 'stream', 'http', 'canvas', 'project', 'viewer',
    ]))
    await vi.waitFor(() => expect(written.join('\n')).toMatch(/\[tailer\] 跟踪汇总 files=\d+ lines=\d+ unparsed=\d+/))
    expect(written.join('\n')).toMatch(/\[stream\] 推送汇总 clients=1 events=0/)
  } finally {
    client.emit('close')
  }
})

it('合并增量、定期心跳、积压改发快照、重新加载无效描述，关闭后停止跟踪', async () => {
  vi.spyOn(ownLog, 'selflog').mockImplementation(() => {})
  const root = await mkdtemp(join(tmpdir(), 'archtecter-stream-'))
  await mkdir(join(root, 'docs'))
  const definition = join(root, 'docs/architecture.yaml')
  await writeFile(definition, 'version: 1\nproject: { name: 临时项目 }\nlog: { timezone: "+00:00" }\nunits: [{ id: arm, name: 臂, summary: 机械臂 }]\n')
  const client = new Client()
  const stream = new Stream(root, DEFAULT_WINDOWS)
  const started = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(started)

  stream.subscribe(client as unknown as ServerResponse)
  try {
    await vi.waitFor(() => expect(client.last<Snapshot>('snapshot')?.sources.root).toBe('missing'))
    const dir = join(root, 'log', ownLog.logDay(started, '+00:00'))
    await mkdir(dir, { recursive: true })
    const file = join(dir, 'log_arm.log')
    const stamp = new Date(started).toISOString().slice(0, 23).replace('T', ' ')
    await writeFile(file, `${stamp} [INFO] [arm] 添加一\n${stamp} [INFO] [arm] 添加二\n`)
    clock.mockReturnValue(started + 1_100)
    await vi.waitFor(() => expect(client.last<Delta>('delta')?.units.arm?.events.map(event => event.summary)).toEqual(['添加一', '添加二']))

    client.blocked = true
    clock.mockReturnValue(started + 5_100)
    await vi.waitFor(() => expect(client.last<{ now: number }>('heartbeat')?.now).toBe(started + 5_100))
    await appendFile(file, `${stamp} [INFO] [arm] 添加三\n`)
    clock.mockReturnValue(started + 6_100)
    await new Promise(resolve => setTimeout(resolve, 600))
    expect(client.last<Delta>('delta')?.units.arm?.events).toHaveLength(2)
    client.blocked = false
    client.emit('drain')
    expect(client.last<Snapshot>('snapshot')?.units.arm.events).toHaveLength(3)

    await writeFile(definition, 'version: 2\nproject: { name: 无效 }\nunits: []\n')
    clock.mockReturnValue(started + 10_100)
    await vi.waitFor(() => expect(client.last<Snapshot>('snapshot')).toMatchObject({
      architecture: null, errors: [expect.objectContaining({ path: expect.stringContaining('version') })],
    }))
    client.emit('close')
    clock.mockReturnValue(started + 15_000)
    const delivered = client.frames.length
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(client.frames).toHaveLength(delivered)
    expect((await readFile(definition, 'utf8')).startsWith('version: 2')).toBe(true)
  } finally {
    if (client.listenerCount('close')) client.emit('close')
    await rm(root, { recursive: true, force: true })
  }
})
