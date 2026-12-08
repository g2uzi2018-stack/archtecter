import ELK, { type ElkExtendedEdge, type ElkNode, type ElkPoint } from 'elkjs/lib/elk-api.js'
import type { Rect } from '@xyflow/react'
import type { Architecture, Flow, Unit } from '../shared/architecture.js'

export const groupId = (id: string) => `group:${id}`
const nodeId = (id: string) => `unit:${id}`

export interface Placement {
  unit: Unit
  parent?: string
  relative: Rect
  box: Rect
}
export interface Wire {
  id: string
  flow: Flow
  paths: { points: ElkPoint[]; end: boolean }[]
  label?: ElkPoint
  width: number
}
export interface Layout {
  boxes: Placement[]
  groups: { id: string; name: string; box: Rect }[]
  wires: Wire[]
  bounds: Rect
}

const space = {
  'elk.spacing.nodeNode': '64',
  // 连线标签不交给 ELK（居中标签会变成额外的一层，使画板宽度翻倍），层间留出一枚标签胶囊的宽度。
  'elk.layered.spacing.nodeNodeBetweenLayers': '124',
  'elk.layered.spacing.edgeNodeBetweenLayers': '18',
  'elk.spacing.edgeNode': '16',
  'elk.spacing.edgeEdge': '14',
}
const rect = (node: ElkNode): Rect => ({ x: node.x ?? 0, y: node.y ?? 0, width: node.width ?? 0, height: node.height ?? 0 })

// 宽屏从左到右排布；窄屏（手机竖屏）改为从上到下，按宽度适配后纵向拖动浏览。
export async function layoutArchitecture(architecture: Architecture, elk: InstanceType<typeof ELK>, direction: 'RIGHT' | 'DOWN' = 'RIGHT'): Promise<Layout> {
  const size = (unit: Unit) => ({
    id: nodeId(unit.id), width: unit.kind === 'external' ? 176 : 248,
    height: unit.kind === 'external' ? 96 : unit.metrics.length ? 253 : 180,
  })
  const groups = architecture.groups.map(group => ({
    id: groupId(group.id),
    children: architecture.units.filter(unit => unit.kind !== 'external' && unit.group === group.id).map(size),
    layoutOptions: { ...space, 'elk.padding': '[top=42,left=20,bottom=20,right=20]' },
  })).filter(group => group.children.length)
  const edges: ElkExtendedEdge[] = architecture.flows.map((flow, index) => ({
    id: String(index), sources: [nodeId(flow.from)], targets: [nodeId(flow.to)],
  }))
  const root: ElkNode = await elk.layout({
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered', 'elk.direction': direction, 'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
      'elk.edgeRouting': 'ORTHOGONAL', 'elk.padding': '[top=8,left=8,bottom=8,right=8]', ...space,
    },
    children: [...groups, ...architecture.units.filter(unit => unit.kind === 'external' || !unit.group).map(size)],
    edges,
  })

  const boxes: Placement[] = []
  const groupBoxes: Layout['groups'] = []
  const byId = new Map(architecture.units.map(unit => [nodeId(unit.id), unit]))
  const origins = new Map<string, ElkPoint>([['root', { x: 0, y: 0 }]])
  const collect = (node: ElkNode, parent?: string) => {
    const relative = rect(node)
    const origin = parent ? origins.get(parent)! : { x: 0, y: 0 }
    const box = { ...relative, x: relative.x + origin.x, y: relative.y + origin.y }
    origins.set(node.id, box)
    const unit = byId.get(node.id)
    if (unit) boxes.push({ unit, relative, box, parent })
    else {
      const group = architecture.groups.find(group => groupId(group.id) === node.id)!
      groupBoxes.push({ id: node.id, name: group.name, box })
      for (const child of node.children ?? []) collect(child, node.id)
    }
  }
  for (const child of root.children ?? []) collect(child)

  const occupied: Rect[] = boxes.map(item => item.box)
  const wires: Wire[] = []
  function addWires(node: ElkNode) {
    for (const edge of node.edges ?? []) {
      const origin = origins.get(edge.container ?? node.id) ?? { x: 0, y: 0 }
      const translate = (point: ElkPoint) => ({ x: point.x + origin.x, y: point.y + origin.y })
      const paths = (edge.sections ?? []).map(section => ({
        points: [section.startPoint, ...(section.bendPoints ?? []), section.endPoint].map(translate),
        end: !section.outgoingSections?.length,
      }))
      const flow = architecture.flows[Number(edge.id)]
      const width = [...flow.label].length * 11 + 14
      wires.push({ id: edge.id, flow, paths, width, label: placeLabel(paths, width, occupied) })
    }
    for (const child of node.children ?? []) addWires(child)
  }
  addWires(root)
  return { boxes: boxes.sort((a, b) => a.box.x - b.box.x || a.box.y - b.box.y), groups: groupBoxes, wires, bounds: rect(root) }
}

function placeLabel(paths: Wire['paths'], width: number, occupied: Rect[]) {
  // 优先放在最长的一段中点附近：横段要能放下整枚胶囊，竖段至少放得下胶囊高度。
  const segments = paths.flatMap(({ points }) => points.slice(1).map((to, index) => ({ from: points[index], to })))
    .map(segment => ({ ...segment, length: Math.hypot(segment.to.x - segment.from.x, segment.to.y - segment.from.y) }))
    .filter(({ from, to, length }) => length >= (from.y === to.y ? width + 16 : 34))
    .sort((a, b) => b.length - a.length)
  const candidates: ElkPoint[] = []
  for (const { from, to, length } of segments) {
    for (let distance = 0; distance < length / 2; distance += 8) for (const sign of distance ? [-1, 1] : [1]) {
      const t = .5 + distance * sign / length
      candidates.push({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t })
    }
  }
  for (const { x, y } of candidates) {
    const box = { x: x - width / 2 - 3, y: y - 13, width: width + 6, height: 26 }
    if (occupied.some(other => box.x < other.x + other.width && box.x + box.width > other.x &&
      box.y < other.y + other.height && box.y + box.height > other.y)) continue
    occupied.push(box)
    return { x, y }
  }
}

const point = ({ x, y }: ElkPoint) => `${x},${y}`
function approach(from: ElkPoint, corner: ElkPoint) {
  const length = Math.hypot(from.x - corner.x, from.y - corner.y)
  const ratio = length ? Math.min(18 / length, .45) : 0
  return { x: corner.x + (from.x - corner.x) * ratio, y: corner.y + (from.y - corner.y) * ratio }
}

export function wirePath(points: ElkPoint[]) {
  if (points.length < 2) return ''
  let path = `M${point(points[0])}`
  for (let index = 1; index < points.length - 1; index++) {
    const corner = points[index]
    path += `L${point(approach(points[index - 1], corner))}Q${point(corner)} ${point(approach(points[index + 1], corner))}`
  }
  return path + `L${point(points[points.length - 1])}`
}
