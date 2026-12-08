import type { FileHandle } from 'node:fs/promises'
import { parseLine, type LogEvent, type UnparsedLine } from '../../shared/log.js'
import { FUTURE_TOLERANCE } from '../../shared/health.js'
import { openProjectFile } from '../paths.js'

const CHUNK = 64 * 1024
export const BACKREAD_LIMIT = 2 * 1024 * 1024

interface FileUpdate {
  events: LogEvent[]
  unparsed: UnparsedLine[]
  lines: number
  incomplete: boolean
  startOffset: number
}

async function readAt(handle: FileHandle, offset: number, length: number) {
  const buffer = Buffer.alloc(length)
  const { bytesRead } = await handle.read(buffer, 0, length, offset)
  return buffer.subarray(0, bytesRead)
}

const text = (buffer: Buffer) => buffer.toString('utf8').replace(/\r$/, '')

async function backread(handle: FileHandle, size: number, after: number, now: number, timezone?: string, signal?: AbortSignal) {
  let offset = size
  const chunks: Buffer[] = []
  let prefix: Buffer = Buffer.alloc(0)
  let covered = false
  while (offset > 0 && size - offset < BACKREAD_LIMIT && !covered && !signal?.aborted) {
    const length = Math.min(CHUNK, offset, BACKREAD_LIMIT - (size - offset))
    offset -= length
    const chunk = await readAt(handle, offset, length)
    chunks.push(chunk)
    const joined = Buffer.concat([chunk, prefix])
    let left = joined.indexOf(10)
    if (left < 0) {
      prefix = joined
      continue
    }
    prefix = joined.subarray(0, left + 1)
    if (offset === 0) left = -1
    for (let right = joined.indexOf(10, left + 1); right >= 0; right = joined.indexOf(10, left + 1)) {
      const parsed = parseLine(text(joined.subarray(left + 1, right)), timezone)
      if (parsed.kind === 'record' && parsed.event.time <= after && parsed.event.time <= now + FUTURE_TOLERANCE) {
        covered = true
        break
      }
      left = right
    }
  }
  let bytes = Buffer.concat(chunks.reverse())
  if (offset > 0 && (await readAt(handle, offset - 1, 1))[0] !== 10) {
    const newline = bytes.indexOf(10)
    const removed = newline < 0 ? bytes.length : newline + 1
    bytes = bytes.subarray(removed)
    offset += removed
    return { bytes, offset, incomplete: !covered, discard: newline < 0 }
  }
  return { bytes, offset, incomplete: offset > 0 && !covered, discard: false }
}

export class LogFile {
  private identity = ''
  private generation = 0
  private offset = 0
  private carry: Buffer = Buffer.alloc(0)
  private discard = false
  private previous?: LogEvent
  readonly modules = new Set<string>()

  constructor(readonly file: string) {}

  async poll(root: string, since: number, now: number, timezone?: string, initial = false, signal?: AbortSignal): Promise<FileUpdate> {
    const { handle, info } = await openProjectFile(root, this.file)
    const result: FileUpdate = { events: [], unparsed: [], lines: 0, incomplete: false, startOffset: this.offset - this.carry.length }
    try {
      const identity = `${info.dev}:${info.ino}`
      if (identity !== this.identity || info.size < this.offset) {
        this.generation++
        this.identity = identity
        this.offset = 0
        result.startOffset = 0
        this.previous = undefined
        this.carry = Buffer.alloc(0)
        this.discard = false
      }
      if (initial && this.offset === 0) {
        const starting = await backread(handle, info.size, since, now, timezone, signal)
        if (signal?.aborted) return result
        this.offset = starting.offset
        result.incomplete = starting.incomplete
        this.consume(starting.bytes, result, now, timezone)
        this.discard = starting.discard
      } else {
        while (this.offset < info.size && !signal?.aborted) {
          const bytes = await readAt(handle, this.offset, Math.min(CHUNK, info.size - this.offset))
          if (!bytes.length) break
          this.consume(bytes, result, now, timezone)
        }
      }
      return result
    } finally {
      await handle.close()
    }
  }

  private consume(bytes: Buffer, result: FileUpdate, now: number, timezone?: string) {
    const offset = this.offset - this.carry.length
    this.offset += bytes.length
    const buffer = Buffer.concat([this.carry, bytes])
    let left = 0
    for (let right = buffer.indexOf(10); right >= 0; right = buffer.indexOf(10, left)) {
      if (this.discard) this.discard = false
      else this.line(text(buffer.subarray(left, right)), offset + left, result, now, timezone)
      left = right + 1
    }
    this.carry = this.discard ? Buffer.alloc(0) : buffer.subarray(left)
  }

  private line(raw: string, offset: number, result: FileUpdate, now: number, timezone?: string) {
    result.lines++
    const parsed = parseLine(raw, timezone)
    const source = { file: this.file, offset }
    const id = `${this.file}:${this.generation}:${offset}`
    if (parsed.kind === 'record') {
      this.modules.add(parsed.event.module)
      this.previous = { ...parsed.event, id, source }
      result.events.push(this.previous)
    } else if (parsed.kind === 'continuation' && this.previous) {
      const previous = this.previous
      this.previous = { ...previous, detail: [...previous.detail, raw] }
      if (result.events.at(-1)?.id === previous.id) result.events[result.events.length - 1] = this.previous
      else result.events.push(this.previous)
    } else {
      this.previous = undefined
      result.unparsed.push({ id, time: now, raw, source })
    }
  }
}
