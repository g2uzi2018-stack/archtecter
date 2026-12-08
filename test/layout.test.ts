import { readFile } from 'node:fs/promises'
import { describe, it, expect } from 'vitest'
import ELK from 'elkjs'
import { parse } from 'yaml'
import { parseArchitecture } from '../src/shared/architecture.js'
import { layoutArchitecture } from '../src/web/layout.js'

describe('画板布局', () => {
  it.each(['../docs/architecture.yaml', '../examples/chess_robot/docs/architecture.yaml'])('绘制 %s 的所有连线且标签不覆盖卡片', async filename => {
    const input = parse(await readFile(new URL(filename, import.meta.url), 'utf8'))
    const result = parseArchitecture(input)
    if (!result.success) throw new Error('描述文件无效')
    const elk = new ELK()
    const layout = await layoutArchitecture(result.data, elk)
    expect(layout.boxes).toHaveLength(result.data.units.length)
    expect(layout.wires).toHaveLength(result.data.flows.length)
    expect(layout.boxes.filter(box => box.unit.kind === 'external').every(box => !box.parent)).toBe(true)
    for (const wire of layout.wires) {
      expect(wire.paths.length, wire.flow.label).toBeGreaterThan(0)
      expect(wire.label, wire.flow.label).toBeDefined()
      const { x, y } = wire.label!
      expect(layout.boxes.some(({ box }) => x - wire.width / 2 < box.x + box.width &&
        x + wire.width / 2 > box.x && y - 10 < box.y + box.height && y + 10 > box.y), wire.flow.label).toBe(false)
    }
  })
})
