/**
 * The mock CLI's `workflow-test-live` scenario holds the run at each step a spec watches when it
 * is given ` gate:<prefix>`, and emits nothing past a step until that step's gate file exists.
 *
 * 2026-12-09: workflow-live-run.spec.ts failed about 2 runs in 5 on a loaded machine. The mock
 * ran on the real clock only, the page heard it late and in bursts (snapshots planned 450 ms apart
 * arrived 1 to 4 ms apart, 1.9 s late), and the page drew only the newest one, so whichever step
 * was shortest was never recorded. With the gate the spec opens a step's hold only once its
 * recorder saw that step (tests/e2e/browser/held-steps.ts).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const MOCK = path.resolve(import.meta.dirname, 'mock-claude.mjs')
const STEPS = 7

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms))
let child: ChildProcess | null = null
let home = ''

afterEach(() => {
  child?.kill()
  child = null
  if (home) fs.rmSync(home, { recursive: true, force: true })
})

async function until(what: string, ok: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await tick(10)
  }
}

describe('workflow-test-live with a gate', () => {
  it('holds after each step until its gate file exists, then runs to the end', async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-wf-gate-'))
    const prefix = path.join(home, 'gate')
    // One unit of 1 ms: unheld, the whole run is out in well under a second.
    child = spawn(process.execPath, [MOCK, '-p', '--output-format', 'stream-json', `workflow-test-live:1 gate:${prefix}`], { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, HOME: home } })
    const lines: { at: number; line: Record<string, unknown> }[] = []
    let buf = ''
    child.stdout!.on('data', (d: Buffer) => {
      buf += d.toString()
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const raw = buf.slice(0, nl)
        buf = buf.slice(nl + 1)
        try { lines.push({ at: Date.now(), line: JSON.parse(raw) }) } catch { /* not a JSON line */ }
      }
    })
    const progress = () => lines.filter((l) => l.line.subtype === 'task_progress')
    const ended = () => lines.some((l) => l.line.subtype === 'task_notification')
    const agentsOf = (l: { line: Record<string, unknown> }) =>
      (l.line.workflow_progress as { type: string; phaseIndex?: number; agentId?: string; state?: string }[]).filter((e) => e.type === 'workflow_agent')

    for (let step = 1; step <= STEPS; step++) {
      await until(`hold ${step}`, () => fs.existsSync(`${prefix}-${step}.held`))
      await tick(100) // every line written before the hold is read by now
      const seen = progress().length
      await tick(200)
      expect(progress().length, `nothing goes out while step ${step} is held`).toBe(seen)
      expect(ended(), `the run does not end while step ${step} is held`).toBe(false)
      if (step === 1) {
        // Held on Scope's own start: no later phase has an agent yet.
        expect(progress().flatMap(agentsOf).every((a) => a.phaseIndex === 1)).toBe(true)
      }
      if (step === STEPS) {
        // Held on Synthesize's start.
        expect(agentsOf(progress().at(-1)!).some((a) => a.phaseIndex === 5 && a.agentId && a.state === 'start')).toBe(true)
      }
      fs.writeFileSync(`${prefix}-${step}`, 'seen')
    }
    await until('the run to end', ended)
    expect(fs.existsSync(`${prefix}-${STEPS + 1}.held`), 'no hold past the last step').toBe(false)
  })

  it('without a gate it runs on its clock alone', async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-wf-gate-'))
    child = spawn(process.execPath, [MOCK, '-p', '--output-format', 'stream-json', 'workflow-test-live:1'], { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, HOME: home } })
    let out = ''
    child.stdout!.on('data', (d: Buffer) => { out += d.toString() })
    await until('the run to end', () => out.includes('"subtype":"task_notification"'))
    expect(fs.readdirSync(home).filter((f) => f.endsWith('.held'))).toEqual([])
  })
})
