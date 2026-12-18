/**
 * A slow mock turn written with `gate` steps waits for the test's files, never for the clock
 * (tests/providers/mock-claude-turn-gates.mjs). 2026-12-18: session-ask-mark-states.spec.ts read a
 * waiting line the mock's 6-second first words had just replaced, on a loaded machine.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { atStep, takeTurnGates } from './mock-claude-turn-gates.mjs'

const MOCK = path.resolve(import.meta.dirname, 'mock-claude.mjs')
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms))
let child: ChildProcess | null = null
let home = ''

afterEach(() => {
  child?.kill()
  child = null
  if (home) fs.rmSync(home, { recursive: true, force: true })
  home = ''
})

async function until(what: string, ok: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await tick(10)
  }
}

describe('a slow mock turn held on gate files', () => {
  it('takes the prefix out of the words', () => {
    expect(takeTurnGates('slow:gate MOCK_GATES:/tmp/x/g What drains first?')).toEqual({ prefix: '/tmp/x/g', words: 'slow:gate What drains first?' })
    expect(takeTurnGates('slow:500 hello')).toEqual({ prefix: null, words: 'slow:500 hello' })
  })

  it('runs a gated step only once its file exists, says it waits, and cancels', async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-turn-gate-'))
    const prefix = path.join(home, 'g')
    let ran = 0
    atStep('gate', prefix, 'speak', () => { ran++ })
    await until('the hold note', () => fs.existsSync(`${prefix}-speak.held`))
    await tick(300)
    expect(ran, 'nothing runs while the gate is shut').toBe(0)
    fs.writeFileSync(`${prefix}-speak`, 'open')
    await until('the step', () => ran === 1)
    let cancelled = 0
    const cancel = atStep('gate', prefix, 'done', () => { cancelled++ })
    cancel()
    fs.writeFileSync(`${prefix}-done`, 'open')
    await tick(200)
    expect(cancelled, 'a cancelled step never runs').toBe(0)
  })

  it('keeps a step given in ms on the clock', async () => {
    let ran = 0
    atStep(20, null, 'speak', () => { ran++ })
    await until('the timed step', () => ran === 1, 2_000)
  })

  it('lands the result of `slow:gate` only after its done file exists', async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-turn-gate-'))
    const prefix = path.join(home, 'g')
    child = spawn(process.execPath, [MOCK, '-p', '--output-format', 'stream-json', `slow:gate MOCK_GATES:${prefix} hello there`], { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, HOME: home } })
    const lines: Record<string, unknown>[] = []
    let buf = ''
    child.stdout!.on('data', (d: Buffer) => {
      buf += d.toString()
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const raw = buf.slice(0, nl)
        buf = buf.slice(nl + 1)
        try { lines.push(JSON.parse(raw)) } catch { /* not a JSON line */ }
      }
    })
    const result = () => lines.find((l) => l.type === 'result') as { result?: string } | undefined
    await until('the hold note', () => fs.existsSync(`${prefix}-done.held`))
    await tick(400)
    expect(result(), 'no result while the gate is shut').toBeUndefined()
    fs.writeFileSync(`${prefix}-done`, 'open')
    await until('the result', () => !!result())
    expect(result()!.result).toContain('hello there')
    expect(result()!.result).not.toContain('MOCK_GATES')
  })
})
