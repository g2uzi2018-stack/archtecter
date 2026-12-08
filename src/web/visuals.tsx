import { useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import {
  Activity, Bot, Camera, CircleCheck, CircleDashed, ClockAlert, Cpu, Crosshair, FileCheck,
  FolderGit2, Globe, Grip, Hand, Hourglass, LayoutDashboard, Moon, OctagonX, RadioTower,
  ScanSearch, ScrollText, TriangleAlert, Unplug, User, Workflow, type LucideIcon,
} from 'lucide-react'
import type { Unit } from '../shared/architecture.js'
import type { Health, HealthKey } from '../shared/health.js'

const unitIcons: Record<string, LucideIcon> = {
  bot: Bot, camera: Camera, cpu: Cpu, crosshair: Crosshair, 'file-check': FileCheck, 'folder-git-2': FolderGit2,
  globe: Globe, grip: Grip, hand: Hand, 'layout-dashboard': LayoutDashboard, 'radio-tower': RadioTower,
  'scan-search': ScanSearch, 'scroll-text': ScrollText, user: User, workflow: Workflow,
}

const healthIcons: Record<HealthKey, LucideIcon> = {
  offline: Unplug, unknown: CircleDashed, waiting: Hourglass, error: OctagonX, stale: ClockAlert,
  warning: TriangleAlert, normal: CircleCheck, active: Activity, idle: Moon,
}
export function HealthPill({ health, title }: { health: Pick<Health, 'key' | 'label'>; title?: string }) {
  const Icon = healthIcons[health.key]
  return <span className={`pill state-${health.key}`} title={title}><Icon className="icon" aria-hidden /><span>{health.label}</span></span>
}

export function UnitIcon({ unit }: { unit?: Unit }) {
  const name = unit?.icon
  const [loaded, setLoaded] = useState<{ name: string; icon: LucideIcon }>()
  useEffect(() => {
    if (!name || Object.hasOwn(unitIcons, name)) return
    let cancelled = false
    const key = name.split('-').map(word => word[0].toUpperCase() + word.slice(1)).join('')
    void import('./unit-icons.js').then(({ unitIcon }) => {
      const icon = unitIcon(key)
      if (!cancelled && icon) setLoaded({ name, icon })
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [name])
  const Icon = (name && Object.hasOwn(unitIcons, name) ? unitIcons[name] :
    loaded?.name === name ? loaded?.icon : undefined) ?? (unit?.kind === 'external' ? Globe : Workflow)
  return <span className="unit-icon"><Icon className="icon" aria-hidden strokeWidth={1.75} /></span>
}

export function Tool({ icon: Icon, label, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & {
  icon: LucideIcon
  label: string
  children?: ReactNode
}) {
  return <button type="button" className="tool" aria-label={label} title={label} {...props}>
    <Icon className="icon" aria-hidden strokeWidth={1.75} />{children}
  </button>
}

export function useMedia(query: string) {
  const [matches, setMatches] = useState(() => matchMedia(query).matches)
  useEffect(() => {
    const media = matchMedia(query)
    const change = () => setMatches(media.matches)
    media.addEventListener('change', change)
    return () => media.removeEventListener('change', change)
  }, [query])
  return matches
}
