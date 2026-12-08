import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { motion, useDragControls } from 'motion/react'
import { ChevronRight, Copy, Pause, Play, X } from 'lucide-react'
import type { Architecture, Unit } from '../shared/architecture.js'
import { clockText, formatParams, isError } from '../shared/log.js'
import { useLive } from './live.js'
import { useUnitData } from './unit-data.js'
import { HealthPill, Tool, UnitIcon } from './visuals.js'
import { Reading } from './UnitCard.js'

const tabs = { overview: '概览', events: '事件', composition: '组成', docs: '文档' }
export type Tab = keyof typeof tabs

function EventList({ unit }: { unit: Unit }) {
  const { events } = useUnitData(unit)
  const diagnostics = useLive(state => state.snapshot?.diagnostics)
  const [filter, setFilter] = useState('全部')
  const [paused, setPaused] = useState(false)
  const scroll = useRef<HTMLDivElement>(null)
  const selected = filter === '全部' ? events : events.filter(event => filter === 'ERROR' ? isError(event) : event.level === filter)
  useLayoutEffect(() => {
    const list = scroll.current
    if (list && !paused && !list.querySelector('details[open]')) list.scrollTop = list.scrollHeight
  }, [events, filter, paused, diagnostics])
  const own = diagnostics?.[unit.id]
  const general = diagnostics?.['']
  const count = (own?.count ?? 0) + (general?.count ?? 0)

  return <div className="tab-body event-screen">
    <div className="event-tools">
      <div className="filters" aria-label="按日志等级筛选">
        {['全部', 'DEBUG', 'INFO', 'WARN', 'ERROR'].map(level =>
          <button key={level} className="tool filter" type="button" aria-pressed={filter === level} onClick={() => setFilter(level)}>{level}</button>)}
      </div>
      <Tool icon={paused ? Play : Pause} label={paused ? '恢复滚动' : '暂停滚动'} className="tool pause-tool" aria-pressed={paused}
        onClick={() => setPaused(!paused)}>{paused ? '恢复滚动' : '暂停滚动'}</Tool>
    </div>
    <div className="event-scroll" tabIndex={0} aria-label="日志事件列表" ref={scroll}>
      {selected.length ? <ol className="event-list">{selected.map(event =>
        <li key={event.id} className={`event-row${isError(event) ? ' error' : ''}`}>
          <div className="event-meta">
            <time dateTime={new Date(event.time).toISOString()} title={event.raw.slice(0, 23)}>{clockText(event)}</time>
            <span className={`level ${event.level}`}>{event.level}</span><span>{event.module}</span>
          </div>
          <div>{event.summary}</div>
          {!!Object.keys(event.params).length && <div className="event-params">{formatParams(event.params)}</div>}
          {!!event.detail.length && <details><summary>展开续行</summary><pre>{event.detail.join('\n')}</pre></details>}
        </li>)}</ol> : <p className="empty-text">暂无符合条件的事件</p>}
      {count > 0 && <details className="event-unparsed">
        <summary>无法解析的行（{count}）</summary>
        <ul className="event-list">{[...own?.lines ?? [], ...general?.lines ?? []].map(line => <li key={line.id} className="event-row">
          <div className="event-meta">{line.source.file} · 字节 {line.source.offset}</div><code>{line.raw || '（空行）'}</code>
        </li>)}</ul>
      </details>}
    </div>
  </div>
}

function Relations({ unit, architecture, upstream, select }: {
  unit: Unit; architecture: Architecture; upstream?: boolean; select: (id: string) => void
}) {
  const unitMap = new Map(architecture.units.map(item => [item.id, item]))
  const flows = architecture.flows.filter(flow => upstream ? flow.to === unit.id : flow.from === unit.id)
  if (!flows.length) return null
  return <section><h3 className="section-title">{upstream ? '上游' : '下游'}</h3><ul className="relations">
    {flows.map((flow, index) => {
      const peer = unitMap.get(upstream ? flow.from : flow.to)!
      return <li key={index}><button className="relation" type="button" onClick={() => select(peer.id)}>
        <UnitIcon unit={peer} /><span><span className="relation-name">{peer.name}</span>
          <span className="relation-meta caption">{[flow.label, ...flow.via ? [flow.via].flat() : []].join(' · ')}</span></span>
        <ChevronRight className="icon" aria-hidden />
      </button></li>
    })}
  </ul></section>
}

async function copyText(text: string) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text)
  const field = document.createElement('textarea')
  const active = document.activeElement as HTMLElement | null
  field.value = text
  field.style.position = 'fixed'
  field.style.opacity = '0'
  document.body.append(field)
  field.select()
  const copied = document.execCommand('copy')
  field.remove()
  active?.focus({ preventScroll: true })
  if (!copied) throw new Error('复制失败')
}

function CopyList({ items, docs, feedback }: { items: string[]; docs?: boolean; feedback: (text: string) => void }) {
  return <ul className={docs ? 'doc-list' : 'composition-list'}>{items.map((item, index) => <li key={index}>
    <code>{item}</code>
    <Tool icon={Copy} label={`复制 ${item}`} onClick={() => void copyText(item).then(() => feedback('已复制'), () => feedback('复制失败'))} />
  </li>)}</ul>
}

const composition = (unit: Unit) => [
  { title: '组成部分', items: unit.parts },
  { title: '源码目录', items: unit.code },
  { title: '启动入口', items: unit.entry ? [unit.entry] : [] },
].filter(group => group.items.length)

export function Detail({ architecture, unit, tab, setTab, narrow, reduced, close, select, takeFocus, feedback }: {
  architecture: Architecture; unit: Unit; tab: Tab; setTab: (tab: Tab) => void; narrow: boolean; reduced: boolean;
  close: () => void; select: (id: string) => void; takeFocus: number; feedback: (text: string) => void
}) {
  const { data, health, now, active } = useUnitData(unit)
  const drag = useDragControls()
  const panel = useRef<HTMLElement>(null)
  const drawerStart = useRef(0)
  useEffect(() => {
    if (takeFocus) panel.current?.querySelector<HTMLButtonElement>('.detail-heading button')?.focus({ preventScroll: true })
  }, [takeFocus])
  function tabKeys(event: KeyboardEvent<HTMLDivElement>) {
    const keys = Object.keys(tabs) as Tab[]
    const index = keys.indexOf(tab)
    const next = event.key === 'ArrowRight' ? keys[(index + 1) % keys.length]
      : event.key === 'ArrowLeft' ? keys[(index + keys.length - 1) % keys.length]
      : event.key === 'Home' ? keys[0] : event.key === 'End' ? keys.at(-1) : undefined
    if (!next) return
    event.preventDefault()
    setTab(next)
    document.getElementById(`tab-${next}`)?.focus({ preventScroll: true })
  }

  const enter = narrow ? { x: 0, y: 'calc(100% + 12px)' } : { x: 'calc(100% + 12px)', y: 0 }
  return <motion.aside ref={panel} className="panel" id="detail-panel" aria-labelledby="detail-title"
    initial={reduced ? { opacity: 0 } : { opacity: 1, ...enter }}
    animate={{ x: 0, y: 0, opacity: 1 }} exit={reduced ? { opacity: 0 } : enter}
    transition={reduced ? { duration: .15 } : { type: 'spring', visualDuration: .35, bounce: .12 }}
    drag={narrow && !reduced ? 'y' : false} dragListener={false} dragControls={drag} dragConstraints={{ top: 0, bottom: 0 }}
    dragElastic={{ top: 0, bottom: .55 }} dragSnapToOrigin
    onDragEnd={(_event, info) => { if (info.offset.y > 68 || info.velocity.y > 550) close() }}>
    <button type="button" className="drawer-handle" title="向下拖动关闭" aria-label="关闭详情抽屉"
      onPointerDown={event => {
        if (reduced) {
          drawerStart.current = event.clientY
          event.currentTarget.setPointerCapture(event.pointerId)
        } else drag.start(event)
      }}
      onPointerUp={event => { if (reduced && event.clientY - drawerStart.current > 68) close() }}
      onClick={event => { if (event.detail === 0) close() }} />
    <header className="panel-head">
      <div className="detail-heading"><UnitIcon unit={unit} /><h2 id="detail-title">{unit.name}</h2>
        <Tool icon={X} label="关闭详情（Esc）" onClick={close} /></div>
      {unit.kind !== 'external' && <>
        <div className="status-row"><HealthPill health={health} /></div>
        <p className="caption panel-reason">{health.reason}</p>
      </>}
      <p className="panel-summary">{unit.summary}</p>
    </header>
    <div className="tabs" role="tablist" aria-label="详情页签" onKeyDown={tabKeys}>
      {(Object.entries(tabs) as [Tab, string][]).map(([key, title]) =>
        <button key={key} type="button" role="tab" id={`tab-${key}`} aria-controls="detail-content"
          aria-selected={tab === key} tabIndex={tab === key ? 0 : -1} onClick={() => setTab(key)}>{title}</button>)}
    </div>
    <div key={`${unit.id}:${tab}`} id="detail-content" className="panel-content" role="tabpanel" aria-labelledby={`tab-${tab}`} tabIndex={0}>
      {tab === 'overview' && <div className="tab-body is-switching">
        {!!unit.metrics.length && unit.kind !== 'external' && <section><h3 className="section-title">读数</h3>
          <div className="readings">{unit.metrics.map((metric, index) => <div className="reading" key={index}>
            <Reading metric={metric} reading={data?.facts.readings[index]} now={now} active={active} />
          </div>)}</div>
        </section>}
        <Relations unit={unit} architecture={architecture} upstream select={select} />
        <Relations unit={unit} architecture={architecture} select={select} />
        {!(unit.metrics.length && unit.kind !== 'external') && !architecture.flows.some(flow => flow.from === unit.id || flow.to === unit.id) &&
          <p className="empty-text">暂无读数或关联单元</p>}
      </div>}
      {tab === 'events' && (unit.kind === 'external' ? <div className="tab-body"><p className="empty-text">外部实体无事件流</p></div> : <EventList unit={unit} />)}
      {tab === 'composition' && <div className="tab-body is-switching">{composition(unit).length ? composition(unit).map(group =>
        <section key={group.title}><h3 className="section-title">{group.title}</h3><CopyList items={group.items} feedback={feedback} /></section>)
        : <p className="empty-text">暂无组成说明</p>}</div>}
      {tab === 'docs' && <div className="tab-body is-switching">{unit.docs.length ? <>
        <CopyList items={unit.docs} docs feedback={feedback} /><p className="empty-text caption">文档内容与章节将在 M2 中渲染。</p>
      </> : <p className="empty-text">暂无文档引用</p>}</div>}
    </div>
  </motion.aside>
}
