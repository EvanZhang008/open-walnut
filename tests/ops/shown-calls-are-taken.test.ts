/**
 * Every tool call Walnut's own words show is one the tool takes.
 *
 * 2026-12-19: the hold on an unread rule told the agent to read `memory_read memory/USER.md`. Agents
 * sent just that, as `{"path":"memory/USER.md"}`; the tool took only `{"doc":"user"}`, and by
 * 2026-12-23 memory_read rang "Agents often call a tool wrong" at 35.8 %, from fourteen sessions.
 * tests/ops/refusal-says-what-a-key-is.test.ts could not see it: it checks that a refusal teaches
 * the call, and here Walnut had taught the wrong one first.
 *
 * The guard reads every source file and shipped skill for an op's name followed by its arguments
 * (`op {json}`, `op '{json}'`, `op key:"value"`, `op key=value`, or a bare path) and asks the op.
 * A placeholder (`<id>`, `${id}`, `...`, `a|b`) stands for any value; keys and plain choices are checked.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { CALL_META_KEYS } from '../../src/ops/close-call.js'
import { getOp, listOps, parseOpArgs } from '../../src/ops/index.js'

const root = path.resolve(__dirname, '../..')
const PLACE = '__any__'

/** The balanced `{...}` at `at`, or null (cut off at 600 characters: no shown call is longer). */
function braces(s: string, at: number): string | null {
  let depth = 0
  for (let i = at; i < Math.min(s.length, at + 600); i++) {
    if (s[i] === '{') depth++
    else if (s[i] === '}' && --depth === 0) return s.slice(at, i + 1)
  }
  return null
}

/** What is wrong with a shown call's arguments: a key the op does not take, or a choice it does not know. */
export function wrongShown(name: string, args: Record<string, unknown>): string {
  // `_full` and the call id are every op's, taken out before the op reads its own (executeOp).
  const own = Object.fromEntries(Object.entries(args).filter(([k]) => !CALL_META_KEYS.includes(k)))
  const r = parseOpArgs(getOp(name)!, own)
  if (r.ok) return ''
  const keys = /Unrecognized key/.test(r.message)
  // A choice is judged only when written out: a placeholder stands for one the reader picks.
  const choices = [...r.message.matchAll(/(?:: |; )(\w+): Invalid option/g)].map((m) => m[1]!)
    .filter((k) => typeof args[k] === 'string' && !String(args[k]).includes(PLACE) && !String(args[k]).includes('|'))
  return keys || choices.length ? r.message.slice(0, 200) : ''
}

/** Every call shown in `text`, as [op, arguments, as written]. */
export function shownCalls(text: string, names: readonly string[]): [string, Record<string, unknown>, string][] {
  const out: [string, Record<string, unknown>, string][] = []
  const re = new RegExp(`(?<![\\w./-])(?:mcp__walnut__)?(${names.join('|')})(?![\\w(])`, 'g')
  for (const m of text.matchAll(re)) {
    const at = m.index! + m[0].length
    const rest = text.slice(at, at + 700)
    const open = /^ \\?['"`]?\{/.exec(rest)
    if (open) {
      const raw = braces(text, at + open[0].length - 1)
      if (!raw) continue
      const json = raw.replace(/\\(["'`])/g, '$1').replace(/"?\$\{[^{}]*\}"?/g, `"${PLACE}"`).replace(/"<[^">]*>"|<[^<>"]*>/g, `"${PLACE}"`).replace(/\.\.\.|\u2026/g, PLACE)
      let args: unknown
      try { args = JSON.parse(json) } catch { continue }
      if (args && typeof args === 'object' && !Array.isArray(args)) out.push([m[1]!, args as Record<string, unknown>, `${m[1]} ${raw}`])
      continue
    }
    const pair = /^ (\w+)(?:=|:)"([^"]*)"/.exec(rest)
    if (pair) { out.push([m[1]!, { [pair[1]!]: /[<$]/.test(pair[2]!) ? PLACE : pair[2]! }, `${m[1]}${pair[0]}`]); continue }
    // A bare path after the name: no op takes one, so an agent has to guess the key.
    const bare = /^ `?((?:[\w.~-]+\/)*[\w-]+\.(?:md|json|ts|txt))(?=[\s,;.)'"`]|$)/.exec(rest)
    if (bare) out.push([m[1]!, { [`(no key) ${bare[1]}`]: bare[1]! }, `${m[1]} ${bare[1]}`])
  }
  return out
}

describe('every tool call Walnut\'s own words show is one the tool takes', () => {
  const names = listOps({ includeDeprecated: true }).map((o) => o.name).filter((n) => n.includes('_')).sort((a, b) => b.length - a.length)

  it('the scan finds a call shown wrong, and takes the right ones', () => {
    const wrong = (text: string) => shownCalls(text, names).map(([n, a]) => wrongShown(n, a)).filter(Boolean).length
    // The words of 2026-12-19, then other ways to show a call wrong.
    expect(wrong('Read where his rules are kept (memory_read memory/USER.md, the ORG rules)')).toBe(1)
    expect(wrong('board_get {"board":"<id>"}')).toBe(1)
    expect(wrong('memory_read {"doc":"rules"}')).toBe(1)
    expect(wrong('note_read file="a.md"')).toBe(1)
    expect(wrong('memory_read {"doc":"user"}, `task_get {"id":"${id}","_full":true}`, note_read path="<path>", board_get first')).toBe(0)
  })

  it('in every source file and shipped skill', () => {
    const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', 'src'], { cwd: root, encoding: 'utf8' })
      .split('\n').filter((f) => /\.(ts|tsx|md)$/.test(f))
    const wrong: string[] = []
    let seen = 0
    for (const f of files) {
      let text: string
      try { text = fs.readFileSync(path.join(root, f), 'utf8') } catch { continue }
      for (const [name, args, written] of shownCalls(text, names)) {
        seen++
        const why = wrongShown(name, args)
        if (why) wrong.push(`${f}: ${written.slice(0, 160)}\n    -> ${why}`)
      }
    }
    expect(wrong, `${wrong.length} shown calls of ${seen} the tool refuses:\n${wrong.join('\n')}`).toEqual([])
    expect(seen).toBeGreaterThan(100)
  })
})
