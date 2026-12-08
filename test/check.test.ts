import { afterEach, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stringify } from 'yaml'
import { loadDescription } from '../src/server/describe/index.js'
import { check } from '../src/server/describe/check.js'
import * as ownLog from '../src/server/selflog.js'

const temporary: string[] = []
async function fixture(description: unknown) {
  const root = await mkdtemp(join(tmpdir(), 'archtecter-check-'))
  temporary.push(root)
  await mkdir(join(root, 'docs'))
  await writeFile(join(root, 'docs/architecture.yaml'), stringify(description))
  return root
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(temporary.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

it.each(['../', '../examples/chess_robot/'])('现有描述文件 %s 无错误', async directory => {
  const root = await realpath(fileURLToPath(new URL(directory, import.meta.url)))
  expect((await loadDescription(root, false)).errors).toEqual([])
})

it('集中报告重复、无效引用、错误心跳模块及真实路径越界', async () => {
  const root = await fixture({
    version: 1, project: { name: '有误的项目' }, log: { root: 'elsewhere' },
    groups: [{ id: 'one', name: '组' }, { id: 'one', name: '重复' }],
    units: [
      { id: 'arm', name: '臂', summary: '臂', group: 'missing', logs: ['arm'], heartbeat: { match: '汇总', every: '10s', module: 'wrong' },
        code: ['../other'], docs: ['dangling/README.md'] },
      { id: 'arm', name: '重复', summary: '重复', logs: ['arm'] },
    ],
    flows: [{ from: 'unknown', to: 'arm', label: '命令' }],
  })
  await symlink('/tmp', join(root, 'elsewhere'))
  await symlink('/tmp/archtecter-missing-outside', join(root, 'dangling'))
  const result = await loadDescription(root, false)
  expect(result.architecture).toBeNull()
  expect(result.errors.map(issue => issue.path)).toEqual(expect.arrayContaining([
    'groups[1].id', 'units[0].group', 'units[0].heartbeat.module', 'units[1].id', 'units[1].logs',
    'flows[0].from', 'log.root', 'units[0].code[0]', 'units[0].docs[0]',
  ]))
})

it('连线或外部实体过多时提示可读性', async () => {
  const units = ['a', 'b', 'c'].map(id => ({ id, name: id, summary: id, logs: [] }))
  const externals = ['x1', 'x2', 'x3', 'x4', 'x5', 'x6', 'x7'].map(id => ({ id, name: id, kind: 'external', summary: id }))
  const flows = externals.map(({ id }) => ({ from: 'a', to: id, label: '调用' }))
  const root = await fixture({ version: 1, project: { name: '拥挤' }, units: [...units, ...externals], flows })
  const result = await loadDescription(root, false)
  expect(result.errors).toEqual([])
  expect(result.warnings.map(issue => issue.message)).toEqual(expect.arrayContaining([
    expect.stringContaining('外部实体 7 个'), expect.stringContaining('连线 7 条'),
  ]))
})

it('无效字段和重复 YAML 键给出位置', async () => {
  const root = await fixture({ version: 2, project: { name: '项目' }, units: [] })
  expect((await loadDescription(root, false)).errors[0]).toMatchObject({ path: expect.stringMatching(/architecture\.yaml:1.*version/) })
  await writeFile(join(root, 'docs/architecture.yaml'), 'version: 1\nversion: 2\n')
  expect((await loadDescription(root, false)).errors[0]).toMatchObject({ path: 'docs/architecture.yaml:2:1' })
})

it('报告近期缺少的日志证据、未登记模块、找不到路径、标题和接口', async () => {
  vi.spyOn(ownLog, 'selflog').mockImplementation(() => {})
  const root = await fixture({
    version: 1, project: { name: '测试' }, log: { timezone: '+00:00' },
    units: [{ id: 'arm', name: '臂', summary: '臂', logs: ['arm', 'motion'], code: ['missing'],
      docs: ['docs/guide.md#缺失', 'docs/guide.md#正确标题'], heartbeat: { match: '汇总', every: '10s' },
      metrics: [{ key: 'duration', label: '耗时', match: '移动完成' }] }],
    flows: [{ from: 'arm', to: 'arm', label: '调用', via: ['/missing'] }],
  })
  await writeFile(join(root, 'docs/guide.md'), '# 正确标题\n```markdown\n# 缺失\n```\n')
  await writeFile(join(root, 'docs/ros_interfaces.md'), '# 接口\n/available\n')
  const now = Date.now()
  const directory = join(root, 'log', ownLog.logDay(now, '+00:00'))
  await mkdir(directory, { recursive: true })
  const stamp = new Date(now).toISOString().slice(0, 23).replace('T', ' ')
  await writeFile(join(directory, 'log_arm.log'), `${stamp} [INFO] [arm] 开始 duration=2\n${stamp} [INFO] [other] 测试\n`)
  const result = await check(root)
  expect(result.errors).toEqual([])
  expect(result.warnings.map(issue => issue.message)).toEqual([
    '顶层单元数 1 不在 3～12 之间', '在 docs/ros_interfaces.md 中找不到：/missing',
    '路径不存在：missing', '找不到标题：docs/guide.md#缺失', '近期未见日志模块：motion',
    '近期未见心跳：汇总', '近期未见读数参数：duration', '未登记日志模块：other',
  ])
})
