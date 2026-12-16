/**
 * A row the real-use monitor writes from a session's line takes the time the line says (the CLI's
 * own `timestamp`), never the time this server read it (src/core/usage-watch/session-hook.ts).
 *
 * 2026-12-15: a dev host's sessions ran on while the Mac slept; the Mac read their lines at the wake
 * and stamped each failed call then, so 9 of the 29 failures an audit counted in the two minutes
 * after the day's wakes were made during the sleep (a call at 03:17:59 stamped 03:20:04).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { closeUsageWatchStore, readToolErrors, setUsageWatchFile } from '../../../src/core/usage-watch/store.js'
import { _resetUsageRecorderForTesting, flushUsage } from '../../../src/core/usage-watch/record.js'
import { deriveSessionHookPoints } from '../../../src/core/session-hooks/derive/session.js'
import { EventNames } from '../../../src/core/event-bus.js'
import { lineTime, realUseHook, _resetRealUseHookForTesting } from '../../../src/core/usage-watch/session-hook.js'
import { shipsOf } from '../../../src/core/usage-watch/ships.js'
import { _resetHostClocksForTesting, _setHostClockForTesting } from '../../../src/core/offline-merge/host-clock.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')
let dir: string

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'line-time-'))
  setUsageWatchFile(path.join(dir, 'usage-watch.sqlite'))
  _resetUsageRecorderForTesting(true)
  _resetRealUseHookForTesting()
  _resetHostClocksForTesting()
})

afterEach(() => {
  closeUsageWatchStore()
  setUsageWatchFile(null)
  _resetUsageRecorderForTesting(false)
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('a row from a session line takes the line\'s own time', () => {
  it('a failed call read at the wake is recorded when it failed, and a ship when it started', async () => {
    const base = { taskId: 'task-1', sessionId: 'sess-dev', session: { host: 'devbox' } }
    const wroteUse = Date.now() - 125_000
    const wroteResult = Date.now() - 120_000
    await realUseHook.handler!({ ...base, toolName: 'mcp__walnut__task_send', toolUseId: 'u1', input: {}, lineAt: wroteUse } as never)
    await realUseHook.handler!({ ...base, toolUseId: 'u1', result: 'walnut: needs_leader: the leader is away', isError: true, lineAt: wroteResult } as never)
    await realUseHook.handler!({ ...base, toolName: 'Bash', toolUseId: 'u2', input: { command: 'git push origin main' }, lineAt: wroteUse } as never)
    flushUsage(Date.now() + 60_000)
    expect(readToolErrors({ since: 0 }).map((r) => r.at)).toEqual([wroteResult])
    expect(shipsOf('task-1').map((s) => s.at)).toEqual([wroteUse])
  })

  it('a host\'s line time is put on this server\'s clock by the host\'s measured offset', () => {
    _setHostClockForTesting('devbox', 90_000)
    expect(lineTime({ lineAt: 1_799_999_000_000, session: { host: 'devbox' } }, 1_800_000_000_000)).toBe(1_799_999_090_000)
    // A host never measured, and this server's own sessions, are taken as they are.
    expect(lineTime({ lineAt: 1_799_999_000_000, session: { host: 'otherbox' } }, 1_800_000_000_000)).toBe(1_799_999_000_000)
    expect(lineTime({ lineAt: 1_799_999_000_000, session: { host: 'local' } }, 1_800_000_000_000)).toBe(1_799_999_000_000)
    // A host clock far ahead still never stamps a row after now.
    _setHostClockForTesting('devbox', 20 * 60_000)
    expect(lineTime({ lineAt: 1_799_999_000_000, session: { host: 'devbox' } }, 1_800_000_000_000)).toBe(1_800_000_000_000)
  })

  it('a cut read again after a restart (a replayed line) is not counted a second time', async () => {
    const base = { taskId: 'task-1', sessionId: 'sess-dev', session: { host: 'devbox' } }
    const cut = 'Error: result (61,234 characters) exceeds maximum allowed tokens. Output has been saved to /tmp/x.txt'
    await realUseHook.handler!({ ...base, toolName: 'mcp__walnut__task_list', toolUseId: 'c1', input: {} } as never)
    await realUseHook.handler!({ ...base, toolUseId: 'c1', result: cut, replayed: true } as never)
    // The same cut read the first time counts once, at its line's time.
    await realUseHook.handler!({ ...base, toolName: 'mcp__walnut__task_list', toolUseId: 'c2', input: {} } as never)
    const wrote = Date.now() - 120_000
    await realUseHook.handler!({ ...base, toolUseId: 'c2', result: cut, lineAt: wrote } as never)
    flushUsage(Date.now() + 60_000)
    const { readEvents } = await import('../../../src/core/usage-watch/store.js')
    expect(readEvents({ since: 0 }).filter((e) => e.problem === 'cut').map((e) => e.at)).toEqual([wrote])
  })

  it('a line with no time, or a time ahead of this machine\'s clock, takes now', () => {
    expect(lineTime({}, 1_800_000_000_000)).toBe(1_800_000_000_000)
    expect(lineTime({ lineAt: 1_800_000_060_000 }, 1_800_000_000_000)).toBe(1_800_000_000_000)
    expect(lineTime({ lineAt: Number.NaN }, 1_800_000_000_000)).toBe(1_800_000_000_000)
    expect(lineTime({ lineAt: 1_799_999_000_000 }, 1_800_000_000_000)).toBe(1_799_999_000_000)
  })

  it('the hook points carry the line\'s time from the tool events', () => {
    const use = deriveSessionHookPoints({ name: EventNames.SESSION_TOOL_USE, data: { sessionId: 's', toolName: 'Read', toolUseId: 't', input: {}, lineAt: 1_799_999_000_000 } } as never, new Map(), () => {})
    expect(use.find((p) => p.hookPoint === 'onToolUse')?.extraPayload).toMatchObject({ lineAt: 1_799_999_000_000 })
    const res = deriveSessionHookPoints({ name: EventNames.SESSION_TOOL_RESULT, data: { sessionId: 's', toolUseId: 't', result: 'x', lineAt: 1_799_999_001_000 } } as never, new Map(), () => {})
    expect(res[0]?.extraPayload).toMatchObject({ lineAt: 1_799_999_001_000 })
  })
})

describe('the class: every tool event a stream line makes carries its time, and every hook row is stamped with it', () => {
  const srcFiles = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(d, e.name)
    return e.isDirectory() ? srcFiles(p) : /\.tsx?$/.test(e.name) ? [p] : []
  })
  const files = srcFiles(path.join(ROOT, 'src'))

  /** The object literal a call opens at `from` (its first `{` to the matching `}`). */
  const objectAt = (text: string, from: number): string => {
    const open = text.indexOf('{', from)
    let depth = 0
    for (let i = open; i < text.length; i++) {
      if (text[i] === '{') depth++
      else if (text[i] === '}' && --depth === 0) return text.slice(open, i + 1)
    }
    return text.slice(open)
  }

  /** The arguments of the call whose `(` is at `open`, split at its own commas. */
  const argsAt = (text: string, open: number): string[] => {
    const out: string[] = []
    let depth = 0, start = open + 1
    for (let i = open; i < text.length; i++) {
      const c = text[i]
      if (c === '(' || c === '{' || c === '[') depth++
      else if (c === ')' || c === '}' || c === ']') { if (--depth === 0) { out.push(text.slice(start, i).trim()); return out } }
      else if (c === ',' && depth === 1) { out.push(text.slice(start, i).trim()); start = i + 1 }
    }
    return out
  }

  /**
   * Files that emit tool events under a name held in a variable (a frame name mapped to a bus
   * name): their frames carry no line, so no line time. Each with why its read time is the line's.
   */
  const EMIT_BY_NAME: Record<string, string> = {
    'src/providers/session-server-client.ts': 'the opt-in local SDK session server: its frames come live from a process on this machine, read as they are written',
  }

  it('each emit of a tool use or tool result names lineAt', () => {
    const missing: string[] = []
    const byName: string[] = []
    let seen = 0
    for (const f of files) {
      const text = fs.readFileSync(f, 'utf8')
      const rel = path.relative(ROOT, f)
      for (const m of text.matchAll(/bus\.emit\(EventNames\.SESSION_TOOL_(USE|RESULT),/g)) {
        seen++
        if (!/\blineAt\b/.test(objectAt(text, m.index!))) missing.push(`${rel}:${text.slice(0, m.index).split('\n').length}`)
      }
      if (/SESSION_TOOL_(USE|RESULT)\b/.test(text) && /bus\.emit\([a-z]\w*\s*,/.test(text)) byName.push(rel)
    }
    expect(seen, 'the scan found no tool events: it no longer reads them').toBeGreaterThanOrEqual(2)
    expect(missing, 'A tool event with no line time: pass lineAt (lineTimeMs of its line), or a row about the call is stamped when the server read it').toEqual([])
    expect(byName.sort(), 'A file emits tool events by a name in a variable: carry the line time, or list it in EMIT_BY_NAME with why its read time is the line\'s').toEqual(Object.keys(EMIT_BY_NAME).sort())
  })

  it('each row a session hook records is given the line\'s time, never the recorder\'s now', () => {
    const missing: string[] = []
    // The time a row may carry: the line's (`at`, set from lineTime) or lineTime itself.
    const lineTimed = (v: string | undefined) => v !== undefined && (/^at$/.test(v) || /^lineTime\(/.test(v))
    for (const f of files) {
      const text = fs.readFileSync(f, 'utf8')
      if (!/:\s*SessionHookDefinition\b/.test(text)) continue
      const rel = path.relative(ROOT, f)
      for (const m of text.matchAll(/\b(recordToolError|recordShip)\(/g)) {
        const [row] = argsAt(text, m.index! + m[1]!.length)
        const at = row?.startsWith('{') ? /(?:^|[{,]\s*)at\s*(?::\s*([^,}]+(?:\([^)]*\))?)|(?=[,}]))/.exec(row) : null
        const value = at ? (at[1]?.trim() ?? 'at') : undefined
        if (!lineTimed(value)) missing.push(`${rel} ${m[1]} at: ${value ?? '(none)'}`)
      }
      for (const m of text.matchAll(/\brecordConfirmedCut\(/g)) {
        const args = argsAt(text, m.index! + 'recordConfirmedCut'.length)
        if (!lineTimed(args[3])) missing.push(`${rel} recordConfirmedCut at: ${args[3] ?? '(none)'}`)
      }
    }
    expect(missing, 'A row from a session hook not on the line\'s time: pass lineTime(payload)').toEqual([])
  })
})
