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
 * values read from the task (an id, a path, a flag), never on a task object.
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

interface Host { file: string; deps: string[] }

/** Every `useMemo<ReplyThreadHost ...>` of web/src with its dependency list. */
function hosts(): Host[] {
  const found: Host[] = []
  for (const file of sources(root)) {
    const src = fs.readFileSync(file, 'utf8')
    let at = src.indexOf('useMemo<ReplyThreadHost')
    while (at >= 0) {
      // The memo's call ends at the first `]);` after it: its dependency list is the last bracket pair before that.
      const end = src.indexOf(']);', at)
      const open = src.lastIndexOf('[', end)
      found.push({ file: path.relative(root, file), deps: src.slice(open + 1, end).split(',').map((d) => d.trim()).filter(Boolean) })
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
