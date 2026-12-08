import { useLayoutEffect, useRef, useState } from 'react'
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react'
import type { Unit } from '../shared/architecture.js'
import { ageText, type MetricReading } from '../shared/health.js'
import { clockText, formatParams, isAttention, type LogEvent } from '../shared/log.js'
import { HealthPill, UnitIcon } from './visuals.js'
import { useUnitData } from './unit-data.js'
import { useBoard } from './board-state.js'

export type CardNode = Node<{ unit: Unit; order: number }, 'unit'>

export function Reading({ metric, reading, now, active }: {
  metric: Unit['metrics'][number]; reading?: MetricReading; now: number; active: number
}) {
  return <>
    <span className="metric-label caption">{metric.label}</span>
    <span className="metric-display">
      <span className="metric-value" data-empty={reading ? undefined : ''}>{reading?.value ?? '—'}</span>
      {reading && metric.unit && <> <span className="metric-unit">{metric.unit}</span></>}
      {reading && now - reading.time > active && <> <span className="metric-age">· {ageText(reading.time, now, reading.date)}</span></>}
    </span>
  </>
}

function Recent({ event }: { event?: LogEvent }) {
  const attention = !!event && isAttention(event)
  const content = event ? [attention && event.level, event.summary, formatParams(event.params)].filter(Boolean).join(' ') : '暂无事件'
  const text = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const element = text.current
    if (!element || !attention || element.scrollHeight <= 54) return
    const characters = [...content]
    let low = 0
    let high = characters.length
    const preview = (size: number) => characters.slice(0, size).join('').trimEnd() + '…点开看全文'
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2)
      element.textContent = preview(middle)
      if (element.scrollHeight > 54) high = middle
      else low = middle
    }
    element.textContent = preview(low)
    return () => { element.textContent = content }
  }, [content, attention])
  return <span className={`node-last${attention ? ' is-attention' : ''}`} data-level={event?.level}
    title={event ? [event.raw, ...event.detail].join('\n') : undefined}>
    {event && <time dateTime={new Date(event.time).toISOString()}>{clockText(event)}</time>}
    <span ref={text} className="node-last-text">{content}</span>
  </span>
}

export function UnitCard({ data: { unit, order } }: NodeProps<CardNode>) {
  const { data, events, health, now, active } = useUnitData(unit)
  const { selected, related, hover, select, navigate, intro, reduced } = useBoard()
  const dot = useRef<HTMLSpanElement>(null)
  const previousHealth = useRef(health.key)
  const previousEvent = useRef(events.at(-1)?.id)
  const lastFlash = useRef(-Infinity)
  const [pulsing, setPulsing] = useState(false)
  const external = unit.kind === 'external'
  const latest = events.at(-1)
  useLayoutEffect(() => {
    if (previousHealth.current === health.key) return
    previousHealth.current = health.key
    setPulsing(['stale', 'warning', 'error'].includes(health.key) && !reduced)
  }, [health.key, reduced])
  useLayoutEffect(() => {
    if (latest?.id === previousEvent.current) return
    previousEvent.current = latest?.id
    if (!latest || reduced || performance.now() - lastFlash.current < 1_000) return
    lastFlash.current = performance.now()
    const light = dot.current
    light?.classList.remove('flash')
    if (light) {
      void light.offsetWidth
      light.classList.add('flash')
    }
  }, [latest, reduced])

  const metrics = unit.metrics.slice(0, 3)
  return <>
    <Handle type="target" position={Position.Left} isConnectable={false} />
    <div className={intro && !reduced ? 'node-enter' : undefined} style={{ '--enter-delay': `${Math.min(order * 30, 350)}ms` } as React.CSSProperties}>
      <button type="button" data-unit={unit.id}
        className={['node', 'nodrag', 'nopan', external && 'external-node', related.has(unit.id) && 'is-related',
          selected === unit.id && 'just-selected', pulsing && 'is-pulsing', !external && `state-${health.key}`].filter(Boolean).join(' ')}
        aria-label={external ? unit.name : `${unit.name}，${health.label}`} aria-expanded={selected === unit.id}
        onMouseEnter={() => hover(unit.id)} onMouseLeave={() => hover(null)}
        onFocus={event => { if (event.currentTarget.matches(':focus-visible')) hover(unit.id) }}
        onBlur={() => hover(null)}
        onAnimationEnd={event => { if (event.animationName === 'status-ring') setPulsing(false) }}
        onClick={event => select(unit.id, Boolean((event.target as Element).closest('.node-last.is-attention')), event.detail === 0)}
        onKeyDown={event => navigate(event, unit.id)}>
        <span className="node-head"><UnitIcon unit={unit} /><span className="node-title">{unit.name}</span>
          {!external && <span ref={dot} className="node-light" aria-hidden />}</span>
        <span className="node-summary" title={unit.summary}>{unit.summary}</span>
        {!external && <>
          <span className="status-row"><HealthPill health={health} title={health.reason} /></span>
          {!!metrics.length && <span className="node-metrics" style={{ '--columns': metrics.length } as React.CSSProperties}>
            {metrics.map((metric, index) => <span className="node-metric" key={index}>
              <Reading metric={metric} reading={data?.facts.readings[index]} now={now} active={active} />
            </span>)}
          </span>}
          <Recent key={latest?.id ?? 'empty'} event={latest} />
        </>}
      </button>
    </div>
    <Handle type="source" position={Position.Right} isConnectable={false} />
  </>
}
