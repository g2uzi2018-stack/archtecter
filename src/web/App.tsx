import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import {
  Background, BackgroundVariant, ReactFlow, useReactFlow, useViewport,
  type Edge, type EdgeProps, type Node, type NodeProps, type Rect,
} from '@xyflow/react'
import ELK from 'elkjs/lib/elk-api.js'
import elkWorkerUrl from 'elkjs/lib/elk-worker.min.js?url'
import { AnimatePresence } from 'motion/react'
import {
  ChevronDown, ChevronUp, CircleDashed, Info, Minus, Moon, OctagonX, Plus, Sun, TriangleAlert,
  LocateFixed,
} from 'lucide-react'
import { ageText, HEALTH_LABELS, type HealthKey } from '../shared/health.js'
import type { Architecture } from '../shared/architecture.js'
import { useLive, useStream } from './live.js'
import { layoutArchitecture, wirePath, type Layout, type Wire } from './layout.js'
import { UnitCard, type CardNode } from './UnitCard.js'
import { Detail, type Tab } from './Detail.js'
import { HealthPill, Tool, UnitIcon, useMedia } from './visuals.js'
import { BoardContext, useBoard } from './board-state.js'

function GroupNode({ data }: NodeProps<Node<{ name: string }>>) {
  return <div className="group caption" aria-hidden>{data.name}</div>
}

type FlowEdge = Edge<{ wire: Wire }, 'wire'>
function FlowWire({ data }: EdgeProps<FlowEdge>) {
  const { focused, selected } = useBoard()
  if (!data) return null
  const { wire } = data
  const { flow, paths, label, width } = wire
  const related = flow.from === focused || flow.to === focused
  const classes = related ? ` is-related${selected ? ' is-flowing' : ''}` : focused ? ' is-dimmed' : ''
  const id = `flow-arrow-${wire.id}`
  return <g>
    <title>{[flow.label, ...flow.via ? [flow.via].flat() : []].join(' · ')}</title>
    <defs><marker id={id} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto">
      <path d="M1 1l5 3-5 3" fill="none" stroke={related ? 'var(--accent)' : 'var(--separator)'} strokeWidth={related ? 1.75 : 1.5}
        strokeLinecap="round" strokeLinejoin="round" />
    </marker></defs>
    <g className={`wire${classes}`}>{paths.map(({ points, end }, index) =>
      <path key={index} className="wire-path" d={wirePath(points)} markerEnd={end ? `url(#${id})` : undefined} />)}</g>
    {label && <g className={`wire-label${classes}`} transform={`translate(${label.x} ${label.y})`}>
      <rect x={-width / 2} y={-10} width={width} height={20} rx={10} />
      <text textAnchor="middle" dominantBaseline="central">{flow.label}</text>
    </g>}
  </g>
}

const nodeTypes = { unit: UnitCard, zone: GroupNode }
const edgeTypes = { wire: FlowWire }
const minZoom = .12
const maxZoom = 1.6
const clamp = (value: number) => Math.min(maxZoom, Math.max(minZoom, value))

function easeOut(progress: number) {
  let low = 0
  let high = 1
  for (let index = 0; index < 18; index++) {
    const t = (low + high) / 2
    if (.96 * (1 - t) ** 2 * t + t ** 3 < progress) low = t
    else high = t
  }
  const t = (low + high) / 2
  return 2.16 * (1 - t) ** 2 * t + 3 * (1 - t) * t ** 2 + t ** 3
}

const hints: Record<HealthKey, string> = {
  offline: '页面连接已断开', unknown: '无日志来源', waiting: '等待首条记录或首次汇总',
  error: '近期有错误', stale: '汇总超出约定周期', warning: '近期有警告',
  normal: '周期内有汇总且近期无警告和错误', active: '刚刚有记录', idle: '有过记录，最近暂无更新',
}

function Legend({ opened, toggle }: { opened: boolean; toggle: () => void }) {
  return <div className="legend-area">
    <ul id="legend-popover" className="legend-popover material" hidden={!opened}>
      {(Object.entries(HEALTH_LABELS) as [HealthKey, string][]).map(([key, label]) =>
        <li key={key}><HealthPill health={{ key, label }} /><span>{hints[key]}</span></li>)}
    </ul>
    <button className="legend-toggle tool material" type="button" aria-expanded={opened} aria-controls="legend-popover" onClick={toggle}>
      <Info className="icon" aria-hidden />图例{opened ? <ChevronDown className="icon" aria-hidden /> : <ChevronUp className="icon" aria-hidden />}
    </button>
  </div>
}

function Connection() {
  const status = useLive(state => state.status)
  const now = useLive(state => state.now)
  const snapshot = useLive(state => state.snapshot)
  const delivered = useLive(state => state.delivered)
  const latency = useLive(state => state.latency)
  const [notices, setNotices] = useState(false)
  const sources = snapshot?.sources
  const last = sources?.latest
  const live = delivered !== undefined && now - delivered <= 30_000
  const message = status === 'offline' ? '展示断开 · 数据已暂停'
    : status === 'connecting' ? '连接中…'
    : live && latency !== undefined ? `实时 · ${(latency / 1_000).toFixed(1)} s`
    : last ? `已连接 · 最近记录 ${ageText(last.time, now, last.date)}`
    : snapshot && !snapshot.architecture ? '已连接 · 描述文件有错误' : '已连接 · 等待首条记录'
  const key = status === 'offline' ? 'warning' : status === 'connecting' ? 'waiting' : live ? 'normal' : 'idle'
  return <div className="connection-area">
    <div className={`connection pill state-${key}`} role="status" title={message}>
      {status === 'offline' ? <TriangleAlert className="icon" aria-hidden />
        : status === 'connecting' ? <CircleDashed className="icon" aria-hidden /> : <span className="connection-dot" aria-hidden />}
      <span>{message}</span>
    </div>
    {sources && Boolean(sources.future || sources.unregistered.length) && <>
      <Tool icon={Info} label="查看日志提示" onClick={() => setNotices(!notices)} aria-expanded={notices} aria-controls="connection-notes" />
      {notices && <div className="connection-notes material" id="connection-notes">
        {sources.future > 0 && <p>日志时间异常，检查时区或时钟（{sources.future} 条）</p>}
        {!!sources.unregistered.length && <p>未登记日志 · {sources.unregistered.join('、')}</p>}
      </div>}
    </>}
  </div>
}

function union(boxes: Rect[]): Rect {
  const x = Math.min(...boxes.map(box => box.x))
  const y = Math.min(...boxes.map(box => box.y))
  return { x, y, width: Math.max(...boxes.map(box => box.x + box.width)) - x,
    height: Math.max(...boxes.map(box => box.y + box.height)) - y }
}

export function App() {
  useStream()
  const architecture = useLive(state => state.snapshot?.architecture)
  const errors = useLive(state => state.snapshot?.errors)
  const description = useLive(state => state.snapshot?.description) ?? 'docs/architecture.yaml'
  const status = useLive(state => state.status)
  const [layout, setLayout] = useState<Layout>()
  const [layoutError, setLayoutError] = useState<string>()
  const [selectedId, setSelected] = useState<string | null>(null)
  const [hovered, setHovered] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('overview')
  const [takeFocus, setTakeFocus] = useState(0)
  const [legend, setLegend] = useState(false)
  const [toast, setToast] = useState('')
  const [intro, setIntro] = useState(false)
  const didIntro = useRef(false)
  const toastTimer = useRef<number>(undefined)
  const narrow = useMedia('(width < 900px)')
  const reduced = useMedia('(prefers-reduced-motion: reduce)')
  const systemDark = useMedia('(prefers-color-scheme: dark)')
  const [theme, setTheme] = useState(() => {
    try { return localStorage.getItem('archtecter-theme') } catch { return null }
  })
  const dark = theme ? theme === 'dark' : systemDark
  const graph = useRef<HTMLElement>(null)
  const flow = useReactFlow()
  const { zoom } = useViewport()
  const selected = architecture?.units.find(unit => unit.id === selectedId)
  const focused = selected?.id ?? hovered
  const related = useMemo(() => peers(architecture, focused), [architecture, focused])

  function peers(architecture: Architecture | null | undefined, id: string | null) {
    const set = new Set<string>()
    if (id) {
      set.add(id)
      for (const edge of architecture?.flows ?? []) {
        if (edge.from === id) set.add(edge.to)
        if (edge.to === id) set.add(edge.from)
      }
    }
    return set
  }

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  }, [dark])
  useEffect(() => {
    document.body.classList.toggle('panel-open', Boolean(selected))
    return () => { document.body.classList.remove('panel-open') }
  }, [selected])
  useEffect(() => {
    document.title = architecture ? `${architecture.project.name} · archtecter` : 'archtecter'
    setLayout(undefined)
    setLayoutError(undefined)
    if (!architecture) {
      setSelected(null)
      return
    }
    const elk = new ELK({ workerFactory: () => new Worker(elkWorkerUrl) })
    let cancelled = false
    void layoutArchitecture(architecture, elk, narrow ? 'DOWN' : 'RIGHT').then(result => {
      if (cancelled) return
      setLayout(result)
      if (!didIntro.current) {
        didIntro.current = true
        setIntro(true)
      }
    }, () => { if (!cancelled) setLayoutError('无法生成画板布局') })
    return () => { cancelled = true; elk.terminateWorker() }
  }, [architecture, narrow])
  useEffect(() => {
    if (!intro) return
    const timer = window.setTimeout(() => setIntro(false), 600)
    return () => window.clearTimeout(timer)
  }, [intro])
  useEffect(() => () => window.clearTimeout(toastTimer.current), [])

  const view = useCallback((withPanel: boolean) => {
    const width = graph.current?.clientWidth ?? window.innerWidth
    const height = graph.current?.clientHeight ?? window.innerHeight
    const top = (document.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 60) + 12
    const bottom = withPanel && narrow ? Math.max(top + 26, height * .3 - 14) : height - 48
    const usableWidth = withPanel && !narrow ? width - Math.min(440, Math.max(360, width * .32)) - 24 : width
    return { width: usableWidth, top, height: Math.max(26, bottom - top) }
  }, [narrow])

  const frame = useCallback((bounds: Rect, withPanel: boolean, max: number, animate: boolean) => {
    const visible = view(withPanel)
    const padding = narrow ? (withPanel ? 8 : 18) : 40
    const height = Math.max(16, visible.height - 2 * padding)
    const widthFit = (visible.width - 2 * padding) / Math.max(1, bounds.width)
    // 窄屏总览只按宽度适配、顶端对齐，避免整图缩到看不清；其余情况整体放进可见区。
    const byWidth = narrow && !withPanel
    const zoom = clamp(Math.min(max, widthFit, byWidth ? Infinity : height / Math.max(1, bounds.height)))
    const overflow = bounds.height * zoom > height
    void flow.setViewport({
      zoom, x: visible.width / 2 - (bounds.x + bounds.width / 2) * zoom,
      y: overflow ? visible.top + padding - bounds.y * zoom : visible.top + visible.height / 2 - (bounds.y + bounds.height / 2) * zoom,
    }, { duration: animate && !reduced ? 450 : 0, ease: easeOut, interpolate: 'linear' })
  }, [flow, narrow, reduced, view])

  const focusCamera = useCallback((id: string, animate: boolean) => {
    if (!layout) return
    const ids = narrow ? new Set([id]) : peers(architecture, id)
    const boxes = layout.boxes.filter(item => ids.has(item.unit.id)).map(item => item.box)
    if (boxes.length) frame(union(boxes), true, flow.getZoom(), animate)
  }, [architecture, flow, frame, layout, narrow])

  const fit = useCallback((animate = true) => {
    if (!layout || !layout.boxes.length) return
    setLegend(false)
    if (selected) focusCamera(selected.id, animate)
    else frame(layout.bounds, false, 1, animate)
  }, [focusCamera, frame, layout, selected])

  // Fit only when the graph becomes available or the viewport size changes.
  const fitCurrent = useRef(fit)
  fitCurrent.current = fit
  useEffect(() => {
    if (!layout || !flow.viewportInitialized) return
    fitCurrent.current(false)
    const resize = () => fitCurrent.current(false)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [layout, flow.viewportInitialized])

  function select(id: string, showEvents = false, keyboard = false) {
    setSelected(id)
    setHovered(null)
    setLegend(false)
    setTab(showEvents ? 'events' : 'overview')
    setTakeFocus(previous => keyboard ? previous + 1 : 0)
    focusCamera(id, true)
  }

  const close = useCallback((restore = true) => {
    if (!selectedId) return
    setSelected(null)
    if (restore) graph.current?.querySelector<HTMLButtonElement>(`[data-unit="${CSS.escape(selectedId)}"]`)?.focus({ preventScroll: true })
    setHovered(null)
  }, [selectedId])

  useEffect(() => {
    const escape = (event: globalThis.KeyboardEvent) => {
      // F：适配视图（输入框内或带修饰键时不处理）
      if ((event.key === 'f' || event.key === 'F') && !event.ctrlKey && !event.metaKey && !event.altKey &&
        !(event.target instanceof HTMLElement && event.target.closest('input, textarea, [contenteditable]'))) {
        event.preventDefault()
        fit()
        return
      }
      if (event.key !== 'Escape') return
      if (selectedId) close()
      else setLegend(false)
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [selectedId, close, fit])

  function navigate(event: KeyboardEvent, id: string) {
    const vectors: Record<string, [number, number]> = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
    const vector = vectors[event.key]
    if (!vector || !layout) return
    const source = layout.boxes.find(item => item.unit.id === id)
    if (!source) return
    const near = peers(architecture, id)
    const candidates = layout.boxes.filter(item => item.unit.id !== id && near.has(item.unit.id)).map(item => {
      const dx = item.box.x + item.box.width / 2 - source.box.x - source.box.width / 2
      const dy = item.box.y + item.box.height / 2 - source.box.y - source.box.height / 2
      return { item, alignment: (dx * vector[0] + dy * vector[1]) / Math.hypot(dx, dy) }
    }).filter(item => item.alignment > .1).sort((a, b) => b.alignment - a.alignment)
    const peer = candidates[0]?.item
    if (!peer) return
    event.preventDefault()
    event.stopPropagation()
    const visible = view(Boolean(selected))
    const { x, y, zoom } = flow.getViewport()
    const { box } = peer
    if (x + box.x * zoom < 0 || x + (box.x + box.width) * zoom > visible.width ||
      y + box.y * zoom < visible.top || y + (box.y + box.height) * zoom > visible.top + visible.height) {
      frame(box, Boolean(selected), zoom, true)
    }
    graph.current?.querySelector<HTMLButtonElement>(`[data-unit="${CSS.escape(peer.unit.id)}"]`)?.focus({ preventScroll: true })
  }

  const nodes = useMemo<Node[]>(() => layout ? [
    ...layout.groups.map(({ id, box, name }) => ({
      id, type: 'zone', position: { x: box.x, y: box.y }, width: box.width, height: box.height,
      data: { name }, selectable: false, focusable: false, zIndex: 0,
    })),
    ...layout.boxes.map(({ unit, relative, parent }, order): CardNode => ({
      id: unit.id, type: 'unit', position: { x: relative.x, y: relative.y }, parentId: parent,
      width: relative.width, height: relative.height, data: { unit, order }, selectable: false, focusable: false, zIndex: 3,
    })),
  ] : [], [layout])
  const edges = useMemo<FlowEdge[]>(() => (layout?.wires ?? []).map(wire => ({
    id: wire.id, type: 'wire', source: wire.flow.from, target: wire.flow.to,
    data: { wire }, selectable: false, focusable: false, zIndex: 2,
  })), [layout])

  function zoomBy(factor: number) {
    const { x, y, zoom } = flow.getViewport()
    const visible = view(Boolean(selected))
    const next = clamp(zoom * factor)
    const pivotX = visible.width / 2
    const pivotY = visible.top + visible.height / 2
    void flow.setViewport({
      x: pivotX - (pivotX - x) * next / zoom, y: pivotY - (pivotY - y) * next / zoom, zoom: next,
    }, { duration: reduced ? 0 : 150, ease: easeOut, interpolate: 'linear' })
  }

  function toggleTheme() {
    const next = dark ? 'light' : 'dark'
    setTheme(next)
    try { localStorage.setItem('archtecter-theme', next) } catch { /* 储存受限时仍可切换本页主题 */ }
  }
  function feedback(text: string) {
    setToast(text)
    window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(''), 1_500)
  }

  const hasBoard = Boolean(architecture && layout?.boxes.length)
  return <BoardContext.Provider value={{ selected: selected?.id ?? null, focused, related, intro, reduced, hover: setHovered, select, navigate }}>
    <main ref={graph} className={`board${status === 'offline' ? ' is-offline' : ''}`} aria-label="架构画板">
      <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} nodesDraggable={false}
        nodesConnectable={false} nodesFocusable={false} edgesFocusable={false} elementsSelectable={false} autoPanOnNodeFocus={false}
        minZoom={minZoom} maxZoom={maxZoom} zoomOnDoubleClick={false} onPaneClick={() => { close(false); setLegend(false) }}
        proOptions={{ hideAttribution: true }}
        ariaLabelConfig={{ 'node.a11yDescription.default': '使用 Tab 聚焦单元，回车打开详情', 'controls.ariaLabel': '画板缩放' }}>
        <Background variant={BackgroundVariant.Dots} color="var(--canvas-dot)" gap={20} size={2} />
      </ReactFlow>
    </main>
    <header className="topbar material">
      <div className="brand" title={architecture?.project.summary}><UnitIcon /><h1>{architecture?.project.name ?? 'archtecter'}</h1></div>
      <Connection />
      <div className="top-tools">
        <Tool icon={dark ? Sun : Moon} label={dark ? '切换浅色' : '切换深色'} onClick={toggleTheme} />
        <Tool icon={LocateFixed} label="适配视图（F）：把单元放到最适合查看的位置" className="tool fit-tool" onClick={() => fit()} disabled={!hasBoard}>
          <span className="tool-text">适配视图</span></Tool>
      </div>
    </header>
    {(Boolean(errors?.length) || layoutError) && <div className="config-error" role="alert">
      <span className="pill state-error"><OctagonX className="icon" aria-hidden />架构校验</span>
      <h2>{layoutError ?? '描述文件有错误'}</h2>
      <ul>{errors?.map((error, i) => <li key={i}><code>{error.path.startsWith(description) ? error.path : `${description} · ${error.path}`}</code>
        <p>{error.message}</p></li>)}</ul>
    </div>}
    {architecture && layout && !layout.boxes.length && <div className="config-error">描述文件中没有单元</div>}
    <AnimatePresence>
      {architecture && selected && <Detail key="panel" architecture={architecture} unit={selected} tab={tab} setTab={setTab}
        narrow={narrow} reduced={reduced} close={close} select={id => select(id, false, true)} takeFocus={takeFocus} feedback={feedback} />}
    </AnimatePresence>
    {hasBoard && <>
      <Legend opened={legend} toggle={() => setLegend(!legend)} />
      <div className="zoom-control material" role="group" aria-label="缩放控件">
        <Tool icon={Plus} label="放大" onClick={() => zoomBy(1.2)} disabled={zoom >= maxZoom} />
        <output className="zoom-readout caption" aria-label="当前缩放比例">{Math.round(zoom * 100)}%</output>
        <Tool icon={Minus} label="缩小" onClick={() => zoomBy(1 / 1.2)} disabled={zoom <= minZoom} />
        <div className="zoom-divider" aria-hidden />
        <Tool icon={LocateFixed} label="适配视图（F）" onClick={() => fit()} />
      </div>
    </>}
    {toast && <div className="toast material" role="status">{toast}</div>}
  </BoardContext.Provider>
}
