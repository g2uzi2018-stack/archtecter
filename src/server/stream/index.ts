import type { ServerResponse } from 'node:http'
import type { DEFAULT_WINDOWS } from '../../shared/duration.js'
import { emptySources, type Delta, type Snapshot } from '../../shared/protocol.js'
import { descriptionStamp, loadDescription, type Description } from '../describe/index.js'
import { LogTracker } from '../logs/index.js'
import { selflog } from '../selflog.js'

const frame = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
const DELTA_LIMIT = 512 * 1024
// 待发送缓冲超过此值才算积压。write() 返回 false 只表示超过了 16 KB 的高水位，
// 首次快照（约百 KB）必然触发，不能据此判定积压，否则每次接入都会误报并重发快照。
const BACKLOG_LIMIT = 1024 * 1024

interface Client {
  response: ServerResponse
  ready: boolean
  blocked: boolean
  needsSnapshot: boolean
}

export class Stream {
  private readonly clients = new Set<Client>()
  private timer?: NodeJS.Timeout
  private tracker?: LogTracker
  private description?: Description
  private stamp?: string
  private sourceKey = ''
  private lastDescription = 0
  private lastHeartbeat = 0
  private lastSummary = 0
  private pushed = 0
  private working = false
  private session?: AbortController

  constructor(private root: string, private windows: typeof DEFAULT_WINDOWS, private file?: string) {}

  subscribe(response: ServerResponse) {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
      Connection: 'keep-alive',
    })
    response.flushHeaders()
    const client = { response, ready: false, blocked: false, needsSnapshot: false }
    this.clients.add(client)
    selflog('stream', 'INFO', `页面接入 clients=${this.clients.size}`)
    response.on('drain', () => {
      client.blocked = false
      if (client.needsSnapshot && this.description && this.clients.has(client)) this.sendSnapshot(client)
    })
    response.once('close', () => {
      this.clients.delete(client)
      selflog('stream', 'INFO', `页面断开 clients=${this.clients.size}`)
      if (this.clients.size) return
      this.session?.abort()
      this.session = undefined
      clearInterval(this.timer)
      this.timer = undefined
      this.description = undefined
      this.stamp = undefined
      if (this.tracker) selflog('tailer', 'INFO', '停止跟踪 reason=无人查看')
      this.tracker = undefined
    })
    if (!this.timer) {
      this.session = new AbortController()
      const now = Date.now()
      this.pushed = 0
      this.summary(now)
      this.lastHeartbeat = now
      this.lastDescription = 0
      this.timer = setInterval(() => void this.tick(), 250)
      void this.tick()
    } else if (this.description && !this.working) {
      this.sendSnapshot(client)
    }
  }

  private write(client: Client, data: string) {
    if (client.response.destroyed) return
    client.response.write(data)
    client.blocked = client.response.writableLength > BACKLOG_LIMIT
  }

  private snapshot(): Snapshot {
    return {
      now: Date.now(), architecture: this.description?.architecture ?? null, errors: this.description?.errors ?? [],
      description: this.file ?? 'docs/architecture.yaml',
      windows: this.windows, units: this.tracker?.units ?? {}, diagnostics: this.tracker?.diagnostics ?? {},
      sources: this.tracker?.sources ?? emptySources(),
    }
  }

  private sendSnapshot(client: Client, data?: string) {
    if (client.blocked) {
      this.markBacklog(client)
      return
    }
    client.ready = true
    client.needsSnapshot = false
    this.write(client, data ?? frame('snapshot', this.snapshot()))
  }

  private markBacklog(client: Client) {
    if (client.needsSnapshot) return
    client.needsSnapshot = true
    selflog('stream', 'WARN', `推送积压，改发快照 clients=${this.clients.size}`)
  }

  private summary(now: number) {
    selflog('stream', 'INFO', `推送汇总 clients=${this.clients.size} events=${this.pushed}`)
    this.pushed = 0
    this.lastSummary = now
  }

  private async tick() {
    if (this.working || !this.clients.size) return
    this.working = true
    const signal = this.session!.signal
    try {
      const now = Date.now()
      let newDescription = false
      if (!this.description || now - this.lastDescription >= 2_000) {
        this.lastDescription = now
        const stamp = await descriptionStamp(this.root, this.file)
        if (signal.aborted) return
        if (stamp !== this.stamp) {
          const description = await loadDescription(this.root, true, this.file)
          if (signal.aborted) return
          const tracker = description.architecture && new LogTracker(this.root, description.architecture, this.windows.recent, true, signal)
          this.tracker = tracker ?? undefined
          if (tracker) {
            await tracker.start(Date.now())
            if (signal.aborted) return
          }
          this.stamp = stamp
          this.description = description
          newDescription = true
        }
      }
      if (!newDescription) await this.tracker?.tick(now)
      if (signal.aborted) return
      const changes = this.tracker?.drain()
      const sources = this.tracker?.sources
      const sourceKey = JSON.stringify(sources)
      const time = Date.now()
      const latency = changes?.latest ?? -Infinity
      const delta: Delta | undefined = changes && (Number.isFinite(latency) || changes.eventCount || Object.keys(changes.diagnostics).length || sourceKey !== this.sourceKey)
        ? { now: time, units: changes.units, diagnostics: changes.diagnostics, sources: sourceKey !== this.sourceKey ? sources : undefined,
            latency: Number.isFinite(latency) ? Math.max(0, time - latency) : null }
        : undefined
      this.sourceKey = sourceKey
      const replace = newDescription || changes?.reset
      const data = delta && !replace ? frame('delta', delta) : undefined
      let snapshotData: string | undefined
      for (const client of this.clients) {
        if (!client.ready || replace) {
          this.sendSnapshot(client, snapshotData ??= frame('snapshot', this.snapshot()))
        } else if (data) {
          if (client.blocked || client.needsSnapshot) this.markBacklog(client)
          else if (Buffer.byteLength(data) > DELTA_LIMIT) {
            this.markBacklog(client)
            this.sendSnapshot(client, snapshotData ??= frame('snapshot', this.snapshot()))
          } else {
            this.write(client, data)
            this.pushed += changes?.eventCount ?? 0
          }
        }
      }
      if (time - this.lastHeartbeat >= 5_000) {
        const heartbeat = frame('heartbeat', { now: time })
        for (const client of this.clients) if (client.ready && !client.blocked && !client.needsSnapshot) this.write(client, heartbeat)
        this.lastHeartbeat = time
      }
      if (time - this.lastSummary >= 10_000) {
        this.tracker?.summary()
        this.summary(time)
      }
    } catch (error) {
      process.stderr.write(`实时推送失败：${String(error)}\n`)
    } finally {
      this.working = false
    }
  }
}
