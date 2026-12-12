/**
 * A chat's reply host (ReplyThreadContext: whose chat it is, how its Threads open, the node backing
 * them) is the same object until what it reads changes. Every bubble with a thread line or a thread
 * card reads it, so a host made again for each write of the chat's task draws the whole chat again.
 *
 * 2026-12-11: the Org node's host took the node's task (`contact`) as a dependency to read its
 * backing node. A task is a new object with every write of it, so each status line of the node's
 * own agent drew the panel body twice and the chat history twice, where the budget is one and none
 * (tests/e2e/browser/org-send-redraw-budget.spec.ts went red on main).
 *
 * The browser spec measures one page; this names the rule for every host: its memo depends on
 * values read from the task (an id, a path, a flag), never on a task object, and so does every
 * callback the memo depends on (a callback made again for each task write makes the host again:
 * the session panel's `showOwnThreads` did, review of 2026-12-11), nor on the chat's own view: the
 * same callback listed `activeView`, so each click that opened or closed the chat's Threads drew every
 * bubble of the chat again (counted on Home, 2026-12-12: the chat's one bubble on each open and close).
 *
 * What it cannot see: a task object under a name that does not say so (`const me = sessionTask`),
 * and a host made without the `useMemo<ReplyThreadHost ...>` generic. The count below fails when one
 * of today's two hosts stops being found; the browser spec is the measure for the rest.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.join(__dirname, '../../web/src')

function sources(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) sources(p, out)
    else if (/\.tsx?$/.test(e.name)) out.push(p)
  }
  return out
}

/** A dependency that is a whole task: the names the chat's task goes by where a host is made. */
const TASK_OBJECT = /^(contact|owner|row|node|task|\w*Task)$/
/** The chat's own view (the chat or its Threads) and what switches it: new on every switch. */
const VIEW_STATE = /^(activeView|view|\w+View)$/

interface Host { file: string; deps: string[]; callbacks: Record<string, string[]> }

/** The dependency list of a hook call that starts at `at`: the last bracket pair before its first `]);`. */
function depsFrom(src: string, at: number): { deps: string[]; end: number } {
  const end = src.indexOf(']);', at)
  const open = src.lastIndexOf('[', end)
  return { deps: src.slice(open + 1, end).split(',').map((d) => d.trim()).filter(Boolean), end }
}

/** The dependency list of the callback `name` made in `src` (useLeanCallback or useCallback), null when it is none. */
function callbackDeps(src: string, name: string): string[] | null {
  const m = new RegExp(`const ${name} = use(?:Lean)?Callback\\(`).exec(src)
  return m ? depsFrom(src, m.index).deps : null
}

/** Every `useMemo<ReplyThreadHost ...>` of web/src with its dependency list. */
function hosts(): Host[] {
  const found: Host[] = []
  for (const file of sources(root)) {
    const src = fs.readFileSync(file, 'utf8')
    let at = src.indexOf('useMemo<ReplyThreadHost')
    while (at >= 0) {
      const { deps, end } = depsFrom(src, at)
      const callbacks: Record<string, string[]> = {}
      for (const d of deps) { const own = /^\w+$/.test(d) ? callbackDeps(src, d) : null; if (own) callbacks[d] = own }
      found.push({ file: path.relative(root, file), deps, callbacks })
      at = src.indexOf('useMemo<ReplyThreadHost', end)
    }
  }
  return found
}

describe('a chat\'s reply host', () => {
  it('depends on values read from the task, never on the task object', () => {
    const all = hosts()
    // The Org node's and the session panel's: fewer means this guard no longer finds them.
    expect(all.length, JSON.stringify(all)).toBeGreaterThanOrEqual(2)
    const bad = all.flatMap((h) => h.deps.filter((d) => TASK_OBJECT.test(d)).map((d) => `${h.file}: ${d}`))
    expect(bad, 'a task object in a reply host\'s dependencies makes a new host for every write of that task').toEqual([])
  })

  it('and so does every callback its memo depends on', () => {
    const all = hosts()
    // Each host opens its Threads through one callback: none found means this check reads nothing.
    expect(all.every((h) => Object.keys(h.callbacks).length >= 1), JSON.stringify(all)).toBe(true)
    const bad = all.flatMap((h) => Object.entries(h.callbacks).flatMap(([name, deps]) => deps.filter((d) => TASK_OBJECT.test(d)).map((d) => `${h.file}: ${name} depends on ${d}`)))
    expect(bad, 'a callback made again for every task write makes the host that holds it again').toEqual([])
  })

  it('and none of those callbacks depends on the chat\'s own view, which every switch to Threads and back changes', () => {
    const bad = hosts().flatMap((h) => Object.entries(h.callbacks).flatMap(([name, deps]) => deps.filter((d) => VIEW_STATE.test(d)).map((d) => `${h.file}: ${name} depends on ${d}`)))
    expect(bad, 'a host callback made again on each view switch makes a new host, and every bubble of the chat draws again on the click').toEqual([])
    expect(['activeView', 'toggleView', 'view', 'pickView'].every((d) => VIEW_STATE.test(d))).toBe(true)
    expect(['threadsKept', 'ownNodePath', 'setTopPick'].some((d) => VIEW_STATE.test(d))).toBe(false)
  })

  it('reads a callback\'s own dependency list', () => {
    const src = 'const showOwn = useLeanCallback(() => {\n  if (task) go(path);\n}, [kept, task, go]);\nconst other = useCallback(() => 1, [a]);'
    expect(callbackDeps(src, 'showOwn')).toEqual(['kept', 'task', 'go'])
    expect(callbackDeps(src, 'other')).toEqual(['a'])
    expect(callbackDeps(src, 'missing')).toBeNull()
  })

  it('reaches the chat only through such a memo', () => {
    const values: string[] = []
    for (const file of sources(root)) {
      const src = fs.readFileSync(file, 'utf8')
      for (const m of src.matchAll(/<ReplyThreadContext\.Provider value=\{([^}]*)\}/g)) values.push(`${path.relative(root, file)}: ${m[1]!.trim()}`)
    }
    expect(values.length).toBeGreaterThanOrEqual(2)
    // An object written in place (`value={{ chat: ... }}`) is new with every draw of its component.
    expect(values.filter((v) => !/: replyHost$/.test(v))).toEqual([])
  })

  it('the guard itself sees a task object where one is named', () => {
    expect(['contact', 'sessionTask', 'task', 'ownerTask'].every((d) => TASK_OBJECT.test(d))).toBe(true)
    expect(['threadsId', 'showOwnThreads', 'backing', 'ownId', 'ownKeeps', 'ownBacking', 'outerReplyHost', 'threadsKept'].some((d) => TASK_OBJECT.test(d))).toBe(false)
  })
})
