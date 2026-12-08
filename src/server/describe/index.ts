import { readFile, stat } from 'node:fs/promises'
import { LineCounter, parseDocument } from 'yaml'
import { parseArchitecture, type Architecture } from '../../shared/architecture.js'
import type { Issue } from '../../shared/protocol.js'
import { missing, OutsideProject, projectPath, readProjectText, requireReadable } from '../paths.js'
import { selflog } from '../selflog.js'

export const DESCRIPTION = 'docs/architecture.yaml'
const INTERFACES = 'docs/ros_interfaces.md'
export interface Description {
  architecture: Architecture | null
  errors: Issue[]
  warnings: Issue[]
}

function markdownHeadings(content: string) {
  const lines = content.split(/\r?\n/)
  const headings: string[] = []
  let fence = ''
  for (const [index, line] of lines.entries()) {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (marker && (!fence || (marker[0] === fence[0] && marker.length >= fence.length))) {
      fence = fence ? '' : marker
      continue
    }
    if (fence) continue
    const atx = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line)
    if (atx) headings.push(atx[1])
    else if (line.trim() && /^\s{0,3}(?:=+|-+)\s*$/.test(lines[index + 1] ?? '')) headings.push(line.trim())
  }
  return headings.map(heading => heading.replace(/`([^`]+)`/g, '$1'))
}

// file：用 --describe 指定的项目外描述文件（目标项目不可写或不宜改动时使用）；缺省读项目内 docs/architecture.yaml。
export async function loadDescription(root: string, report = true, file?: string): Promise<Description> {
  const label = file ?? DESCRIPTION
  const errors: Issue[] = []
  const warnings: Issue[] = []
  const error = (path: string, message: string) => errors.push({ path, message })
  const warn = (path: string, message: string) => warnings.push({ path, message })
  let architecture: Architecture | null = null
  try {
    const lineCounter = new LineCounter()
    const text = file ? await readFile(file, 'utf8') : await readProjectText(root, DESCRIPTION)
    const doc = parseDocument(text, { lineCounter, prettyErrors: false })
    for (const issue of doc.errors) {
      const { line, col } = lineCounter.linePos(issue.pos[0])
      error(`${label}:${line}:${col}`, `YAML 格式错误：${issue.message}`)
    }
    if (!errors.length) {
      const parsed = parseArchitecture(doc.toJS({ maxAliasCount: 100 }))
      if (parsed.success) architecture = parsed.data
      else for (const issue of parsed.error.issues) {
        const field = issue.path.join('.')
        const value = doc.getIn(issue.path, true)
        const position = (value && typeof value === 'object' && 'range' in value ? value.range as number[] : undefined)?.[0]
        const at = position === undefined ? label : `${label}:${lineCounter.linePos(position).line}`
        error(`${at}${field ? ` · ${field}` : ''}`, `字段不合法：${issue.message}`)
      }
    }
  } catch (cause) {
    error(label, cause instanceof OutsideProject ? cause.message :
      missing(cause) ? '描述文件不存在' : `无法读取描述文件：${(cause as Error).message}`)
  }

  if (architecture) {
    const groups = new Set<string>()
    const units = new Set<string>()
    const modules = new Map<string, string>()
    for (const [index, group] of architecture.groups.entries()) {
      if (groups.has(group.id)) error(`groups[${index}].id`, `分组 id 重复：${group.id}`)
      groups.add(group.id)
    }
    const paths: { reference: string; field: string; directory?: boolean; heading?: string }[] = [
      { reference: architecture.log.root, field: 'log.root', directory: true },
    ]
    const count = architecture.units.filter(unit => unit.kind === 'unit').length
    if (count < 3 || count > 12) warn('units', `顶层单元数 ${count} 不在 3～12 之间`)
    // 画板可读性（02 §3.3）：连线与外部实体过多时顶层画板会缠绕，提示起草者只保留主干关系。
    const externals = architecture.units.length - count
    if (externals > 6) warn('units', `外部实体 ${externals} 个，超过 6 个：合并作用相同的外部实体，或省略只服务单个单元的`)
    if (count && architecture.flows.length > count * 2) warn('flows', `连线 ${architecture.flows.length} 条，超过单元数的 2 倍（${count * 2}）：只保留主干关系，普遍依赖不逐条画`)
    for (const [index, unit] of architecture.units.entries()) {
      const field = `units[${index}]`
      if (units.has(unit.id)) error(`${field}.id`, `单元 id 重复：${unit.id}`)
      units.add(unit.id)
      if (unit.group && !groups.has(unit.group)) error(`${field}.group`, `分组不存在：${unit.group}`)
      for (const module of unit.logs) {
        const previous = modules.get(module)
        if (previous !== undefined && previous !== field) error(`${field}.logs`, `日志模块属于多个单元：${module}`)
        modules.set(module, field)
      }
      if (unit.heartbeat?.module && !unit.logs.includes(unit.heartbeat.module)) {
        error(`${field}.heartbeat.module`, `心跳模块不在该单元的 logs 中：${unit.heartbeat.module}`)
      }
      unit.code.forEach((reference, i) => paths.push({ reference, field: `${field}.code[${i}]` }))
      unit.docs.forEach((value, i) => {
        const [reference, ...heading] = value.split('#')
        paths.push({ reference, heading: heading.length ? heading.join('#') : undefined, field: `${field}.docs[${i}]` })
      })
    }

    let interfaces: string | undefined
    try {
      interfaces = await readProjectText(root, INTERFACES)
    } catch (cause) {
      if (!missing(cause)) warn(INTERFACES, (cause as Error).message)
    }
    for (const [index, flow] of architecture.flows.entries()) {
      for (const direction of ['from', 'to'] as const) {
        if (!units.has(flow[direction])) error(`flows[${index}].${direction}`, `单元不存在：${flow[direction]}`)
      }
      if (interfaces !== undefined && flow.via) for (const via of [flow.via].flat()) {
        if (!interfaces.includes(via)) warn(`flows[${index}].via`, `在 ${INTERFACES} 中找不到：${via}`)
      }
    }

    for (const { reference, field, directory, heading } of paths) {
      if (!reference.trim()) {
        error(field, '路径为空')
        continue
      }
      try {
        const info = await stat(await projectPath(root, reference))
        if (directory) {
          if (!info.isDirectory()) throw new Error('路径不是目录')
          requireReadable(info, true)
        }
        if (heading !== undefined && !markdownHeadings(await readProjectText(root, reference)).includes(heading)) {
          warn(field, `找不到标题：${reference}#${heading}`)
        }
      } catch (cause) {
        if (cause instanceof OutsideProject) error(field, `${cause.message}：${reference}`)
        else warn(field, missing(cause) ? `路径不存在：${reference}` : `${reference}：${(cause as Error).message}`)
      }
    }
  }

  if (report) {
    for (const issue of warnings) selflog('loader', 'WARN', `描述文件警告 ${issue.path}：${issue.message}`)
    if (errors.length) selflog('loader', 'ERROR', `描述文件无效 errors=${errors.length}`)
    selflog('loader', 'INFO', `加载完成 units=${architecture?.units.length ?? 0} flows=${architecture?.flows.length ?? 0} warnings=${warnings.length}`)
  }
  return { architecture: errors.length ? null : architecture, errors, warnings }
}

export async function descriptionStamp(root: string, file?: string) {
  try {
    const path = file ?? await projectPath(root, DESCRIPTION)
    const info = await stat(path, { bigint: true })
    return `${path}:${info.ino}:${info.mtimeNs}:${info.ctimeNs}`
  } catch (cause) {
    return String(cause)
  }
}
