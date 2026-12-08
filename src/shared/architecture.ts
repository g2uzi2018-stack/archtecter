import { z } from 'zod'
import { parseDuration } from './duration.js'

const nonempty = z.string().trim().min(1)
const id = z.string().regex(/^[a-z][a-z0-9_]*$/, '须以小写字母开头，后续只允许小写字母、数字和下划线')
const path = nonempty.refine(value => !value.includes('\0'), '路径包含空字符')
const metric = z.strictObject({
  key: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
  label: nonempty,
  unit: nonempty.optional(),
  match: nonempty.optional(),
})
const unit = z.strictObject({
  id,
  name: nonempty.max(10),
  kind: z.enum(['unit', 'external']).default('unit'),
  icon: z.string().regex(/^[a-z][a-z0-9-]*$/).optional(),
  summary: nonempty.max(40),
  group: id.optional(),
  logs: z.array(nonempty).optional(),
  heartbeat: z.strictObject({
    match: nonempty,
    every: z.string().refine(value => parseDuration(value) !== undefined, '时长应为正整数，单位为 s、m 或 h'),
    module: nonempty.optional(),
  }).optional(),
  metrics: z.array(metric).default([]),
  parts: z.array(nonempty).default([]),
  code: z.array(path).default([]),
  entry: nonempty.optional(),
  docs: z.array(path).default([]),
}).transform(unit => ({ ...unit, logs: unit.logs ?? [unit.id] }))

export const architectureSchema = z.strictObject({
  version: z.literal(1),
  project: z.strictObject({ name: nonempty, summary: nonempty.optional() }),
  log: z.strictObject({
    root: path.default('log'),
    timezone: z.string().regex(/^[+-](?:[01]\d|2[0-3]):[0-5]\d$/, '时区应形如 +08:00').optional(),
  }).prefault({}),
  groups: z.array(z.strictObject({ id, name: nonempty })).default([]),
  units: z.array(unit),
  flows: z.array(z.strictObject({
    from: id,
    to: id,
    label: nonempty.max(8),
    via: z.union([nonempty, z.array(nonempty)]).optional(),
  })).default([]),
})

export function parseArchitecture(input: unknown) {
  return architectureSchema.safeParse(input, { error: z.locales.zhCN().localeError })
}

export type Architecture = z.infer<typeof architectureSchema>
export type Unit = Architecture['units'][number]
export type Flow = Architecture['flows'][number]
