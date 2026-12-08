import { icons, type LucideIcon } from 'lucide-react'

export function unitIcon(name: string) {
  return Object.hasOwn(icons, name) ? (icons as Record<string, LucideIcon>)[name] : undefined
}
