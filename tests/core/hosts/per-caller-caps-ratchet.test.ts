/**
 * Ratchet for "a trigger's check and its task's sessions share one set of places" (2026-12-12,
 * host.busy{cap=task,host=clouddev}: the land link relay, a trigger check acting for its task, and
 * that task's own session refused each other about 1,100 times in 13 hours). Every per-task cap of
 * a host op counts by placeOwner (host-exec-slots.ts), so a check has places of its own. A new host
 * op with a per-task cap that counts by taskId alone fails here.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const DIR = 'src/core/hosts'

describe('every per-task cap of a host op counts per caller', () => {
  const capped = fs.readdirSync(path.join(ROOT, DIR))
    .filter((f) => f.endsWith('.ts') && f !== 'host-exec-slots.ts')
    .filter((f) => /\bMAX_\w+_PER_TASK\b/.test(fs.readFileSync(path.join(ROOT, DIR, f), 'utf8')))

  it('finds the host ops with a per-task cap', () => {
    expect(capped).toEqual(expect.arrayContaining(['host-exec.ts', 'host-http.ts', 'host-mcp.ts', 'host-copy.ts']))
  })

  it.each(capped)('%s counts its cap by placeOwner', (f) => {
    const src = fs.readFileSync(path.join(ROOT, DIR, f), 'utf8')
    expect(src).toMatch(/\bplaceOwner\(/)
    // The cap's own test never counts by the task alone.
    for (const line of src.split('\n').filter((l) => />=\s*MAX_\w+_PER_TASK\b/.test(l))) expect(line).not.toMatch(/caller\.taskId/)
  })

  it('a trigger check\'s caller is named with the sid placeOwner reads', () => {
    const src = fs.readFileSync(path.join(ROOT, DIR, 'trigger-caller.ts'), 'utf8')
    expect(src).toMatch(/sid: `\$\{TRIGGER_CALLER_SID\}/)
    expect(src).not.toMatch(/sid: `trigger:/)
  })
})
