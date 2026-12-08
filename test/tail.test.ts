import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { chmod, mkdir, mkdtemp, rename, rm, symlink, writeFile, appendFile, unlink, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArchitecture, type Architecture } from '../src/shared/architecture.js'
import { LogFile, BACKREAD_LIMIT } from '../src/server/logs/file.js'
import { LogTracker } from '../src/server/logs/index.js'
import { logDay } from '../src/server/selflog.js'

let root: string
let now: number
let path: string
let reference: string
let architecture: Architecture
const record = (time: number, summary: string, module = 'arm') =>
  `${new Date(time).toISOString().slice(0, 23).replace('T', ' ')} [INFO] [${module}] ${summary}\n`
const poll = (file: LogFile, initial = false) => file.poll(root, now - 300_000, now, '+00:00', initial)

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'archtecter-tail-'))
  now = Date.now()
  const log = join('log', logDay(now, '+00:00'))
  await mkdir(join(root, log), { recursive: true })
  reference = join(log, 'log_arm.log')
  path = join(root, reference)
  const result = parseArchitecture({
    version: 1, project: { name: '测试' }, log: { timezone: '+00:00' },
    units: [{ id: 'arm', name: '机械臂', summary: '控制机械臂' }],
  })
  if (!result.success) throw new Error('夹具无效')
  architecture = result.data
})

afterEach(async () => { await rm(root, { recursive: true, force: true }) })

describe('文件尾随', () => {
  it('只读新增字节，缓存半行与分割的 UTF-8，合并跨批续行', async () => {
    const file = new LogFile(reference)
    await writeFile(path, record(now, '初始'))
    expect((await poll(file, true)).events.map(event => event.summary)).toEqual(['初始'])
    const next = Buffer.from(record(now, '追加'))
    await appendFile(path, next.subarray(0, -2))
    expect((await poll(file)).events).toEqual([])
    await appendFile(path, next.subarray(-2))
    const result = await poll(file)
    expect(result.events.map(event => event.summary)).toEqual(['追加'])
    await appendFile(path, '  堆栈\n\t下一行\n无效\n  孤立续行\n')
    const detail = await poll(file)
    expect(detail.events[0].id).toBe(result.events[0].id)
    expect(detail.events[0].detail).toEqual(['  堆栈', '\t下一行'])
    expect(detail.unparsed.map(line => line.raw)).toEqual(['无效', '  孤立续行'])
    expect((await poll(file)).events).toEqual([])
  })

  it('截断和 inode 替换都从头读取，弃掉旧的半行与续行上下文', async () => {
    const file = new LogFile(reference)
    await writeFile(path, record(now, '长'.repeat(200)) + ' 未完成')
    const before = (await poll(file)).events[0]
    await writeFile(path, record(now, '截断'))
    const truncated = (await poll(file)).events[0]
    expect(truncated.summary).toBe('截断')
    expect(truncated.id).not.toBe(before.id)
    await rename(path, path + '.old')
    await writeFile(path, '    孤立续行\n' + record(now, '替换'))
    const replaced = await poll(file)
    expect(replaced.events[0].summary).toBe('替换')
    expect(replaced.events[0].id).not.toBe(truncated.id)
    expect(replaced.unparsed.map(line => line.raw)).toEqual(['    孤立续行'])
  })

  it('回读覆盖窗口就停止，二兆字节仍不足时标记不完整并弃掉切行', async () => {
    const file = new LogFile(reference)
    await writeFile(path, 'a'.repeat(BACKREAD_LIMIT + 1024) + '\n' + record(now - 600_000, '窗口前') + record(now, '当前'))
    const covered = await poll(file, true)
    expect(covered.incomplete).toBe(false)
    expect(covered.unparsed).toHaveLength(0)
    expect(covered.events.map(event => event.summary)).toEqual(['窗口前', '当前'])
    await writeFile(path, 'a'.repeat(BACKREAD_LIMIT + 1024) + '\n' + record(now, '未覆盖'))
    const limited = await poll(new LogFile(reference), true)
    expect(limited.incomplete).toBe(true)
    expect(limited.unparsed).toHaveLength(0)
    expect(limited.events[0].summary).toBe('未覆盖')
  })

  it('找不到文件与权限不足由来源状态区分，文件删除后清除对应事件', async () => {
    const tracker = new LogTracker(root, architecture, 300_000, false)
    await tracker.start(now)
    expect(tracker.sources.root).toBe('readable')
    expect(tracker.units.arm.events).toEqual([])
    await writeFile(path, record(now, '可读'))
    await tracker.tick(now + 1_000)
    expect(tracker.units.arm.events[0].summary).toBe('可读')
    await chmod(path, 0o000)
    await tracker.tick(now + 1_500)
    expect(tracker.sources.unreadable).toEqual(['arm'])
    await chmod(path, 0o644)
    await tracker.tick(now + 2_000)
    expect(tracker.sources.unreadable).toEqual([])
    await unlink(path)
    await tracker.tick(now + 2_500)
    expect(tracker.units.arm.events).toEqual([])
    expect(tracker.units.arm.facts.firstTime).toBeUndefined()
    expect(tracker.drain().reset).toBe(true)
    await chmod(join(root, 'log'), 0)
    await tracker.tick(now + 3_000)
    expect(tracker.sources.root).toBe('unreadable')
    await chmod(join(root, 'log'), 0o755)
    await rm(join(root, 'log'), { recursive: true })
    await tracker.tick(now + 4_000)
    expect(tracker.sources.root).toBe('missing')
  })

  it('按修改时间发现旧日期内的新日志，按行内模块归属，排除超前记录与越界软链接', async () => {
    const directory = join(root, 'log', logDay(now - 4 * 86_400_000, '+00:00'))
    await mkdir(directory)
    const late = join(directory, 'log_arm_02.log')
    await writeFile(late, record(now - 1_000, '先发生') + record(now, '未登记', 'other') + record(now + 6_000, '未来'))
    await writeFile(path, record(now, '稍后发生') + record(now - 800, '迟到'))
    const old = join(directory, 'log_old.log')
    await writeFile(old, record(now, '过时文件'))
    await utimes(old, new Date(now - 90_000_000), new Date(now - 90_000_000))
    await symlink('/etc/hosts', join(directory, 'log_outside.log'))
    const tracker = new LogTracker(root, architecture, 300_000, false)
    await tracker.start(now)
    expect(tracker.units.arm.events.map(event => event.summary)).toEqual(['先发生', '迟到', '稍后发生'])
    expect(tracker.sources.unregistered).toEqual(['other'])
    expect(tracker.sources.future).toBe(1)
    expect(tracker.fileCount).toBe(2)
  })
})
