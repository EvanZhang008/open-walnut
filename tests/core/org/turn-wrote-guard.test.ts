/**
 * Guard: every way a session's turn writes a thread is seen by the reply's link
 * (src/core/org/turn-wrote.ts, experiment reply_turn_threads). Enumerated from the source:
 *   - every write route of the Threads routers (the doors the thread ops call);
 *   - every thread op a session calls (src/ops, `name: 'thread_...'`);
 *   - the turn's card lines, at its end (reply-card.ts); the check before it (reply-card-stop.ts) writes nothing.
 * A door named "links" runs its store write inside writtenByTurn; a "quiet" one says why it changes
 * nothing he sees. A new door, op or card-line write that is in neither list fails here.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { linkingWrite, TURN_WRITE_DOORS, TURN_WRITE_OPS } from '../../../src/core/org/turn-wrote.js'

const ROOT = path.resolve(__dirname, '../../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
// Compact's router joined 2026-12-17: a session writes its records through thread_compact.
const ROUTE_FILES = ['src/web/routes/org-threads-v1.ts', 'src/web/routes/thread-parents-v1.ts', 'src/web/routes/org-threads-compact-v1.ts']
const ROUTE_RE = /\b\w+Router\.(post|patch|put|delete)\('([^']+)'/g

/** Each write route of a Threads router, with the text of its handler (up to the next route). */
function writeRoutes(): Array<{ door: string; body: string }> {
  const out: Array<{ door: string; body: string }> = []
  for (const file of ROUTE_FILES) {
    const src = read(file)
    const all = [...src.matchAll(/\b\w+Router\.(get|post|patch|put|delete)\('([^']+)'/g)]
    for (const [k, m] of all.entries()) {
      if (m[1] === 'get') continue
      out.push({ door: `${m[1]!.toUpperCase()} ${m[2]}`, body: src.slice(m.index!, all[k + 1]?.index ?? src.length) })
    }
  }
  return out
}

describe('every way a turn writes a thread is seen by the link', () => {
  it('every write route of the Threads routers is named, and each that links runs inside writtenByTurn', () => {
    const routes = writeRoutes()
    expect(routes.length).toBeGreaterThan(5)
    for (const file of ROUTE_FILES) expect([...read(file).matchAll(ROUTE_RE)].length).toBeGreaterThan(0)
    const named = new Set(Object.keys(TURN_WRITE_DOORS))
    for (const r of routes) {
      expect(named.has(r.door), `${r.door} is a door a turn writes threads through: name it in TURN_WRITE_DOORS (links, or quiet with why)`).toBe(true)
      if (TURN_WRITE_DOORS[r.door]!.startsWith('links')) expect(r.body, `${r.door} links: its store write runs inside writtenByTurn`).toContain('writtenByTurn(')
      else expect(TURN_WRITE_DOORS[r.door]).toMatch(/^quiet: \S/)
    }
    // No door is named that no longer exists (a card-line door is checked below).
    const doors = new Set(routes.map((r) => r.door))
    for (const d of named) if (/^(POST|PATCH|PUT|DELETE) /.test(d)) expect(doors.has(d), `${d} is named but is no route`).toBe(true)
  })

  it('every thread op a session calls is named with the door it writes through', () => {
    const ops = new Set<string>()
    const dir = path.join(ROOT, 'src/ops')
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.ts'))) {
      for (const m of fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/\bname: '(thread_[a-z_]+)'/g)) ops.add(m[1]!)
    }
    expect(ops.size).toBeGreaterThan(5)
    for (const op of ops) {
      if (op === 'thread_list' || op === 'thread_get') continue
      expect(op in TURN_WRITE_OPS, `${op} writes threads: name its door in TURN_WRITE_OPS`).toBe(true)
      const door = TURN_WRITE_OPS[op]
      if (door) expect(TURN_WRITE_DOORS[door], `${op}'s door ${door}`).toBeDefined()
    }
  })

  it('the turn\'s card lines write inside writtenByTurn at its end, and the check before it writes none', () => {
    const end = read('src/core/org/reply-card.ts')
    expect(end).toMatch(/writtenByTurn\(\{ sid: sessionId, at: [^}]+\}, \(\) => writeCards\(/)
    // Every store write the card lines make goes through writeCards, the one call wrapped above.
    expect([...end.matchAll(/await writeCards\(|\(\) => writeCards\(/g)]).toHaveLength(1)
    const stop = read('src/core/org/reply-card-stop.ts')
    expect([...stop.matchAll(/\b(applyNeedsCard|applyCloseCard|patchThread|applyThreadLines|writtenByTurn)\(/g)].map((m) => m[1])).toEqual([])
    expect(TURN_WRITE_DOORS['reply card lines']).toMatch(/^links/)
    // The inbox update a session files as a thread (every other caller: turn-wrote-callers.test.ts).
    expect(read('src/web/routes/human-inbox-v1.ts')).toMatch(/writtenByTurn\(opTurn\(\{ sid: callerSid\(req\) \}, 'human_inbox_send', req\.headers\['x-walnut-op-id'\]\), \(\) => fileLetterAsThreadUpdate\(/)
    expect(TURN_WRITE_DOORS['inbox update filed as a thread']).toMatch(/^links/)
  })

  it('every writtenByTurn call in src places its mark by something its rows keep: an op call, or the reply row', () => {
    // A mark with neither is placed by its time alone, and a turn within seconds of it (or an end heard
    // late) leaves the reply with no line (2026-12-10: card lines read at an end that streamed nothing).
    const TIME_ONLY: Record<string, string> = {
      'src/core/org/reply-held-decision.ts': 'a held reply\'s decision, stored right after that check with the time it began',
      'src/core/org/card-line-below.ts': 'a line written on a thread another node holds at the writer\'s turn end; the reply row is a row of the writer\'s chat, not of that node\'s, so the end\'s time places it',
    }
    const files: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`
        if (e.isDirectory()) walk(rel)
        else if (rel.endsWith('.ts') && rel !== 'src/core/org/turn-wrote.ts') files.push(rel)
      }
    }
    walk('src')
    const calls: Array<{ file: string; door: string }> = []
    for (const file of files) {
      const src = read(file)
      for (const m of src.matchAll(/writtenByTurn\((?!turn)/g)) calls.push({ file, door: src.slice(m.index! + 'writtenByTurn('.length).split('=>')[0]! })
    }
    expect(calls.length).toBeGreaterThan(5)
    for (const c of calls) {
      if (/^\s*opTurn\(/.test(c.door)) continue
      if (/^\s*x\.turn\b/.test(c.door)) {
        // The door is handed in: every call of the file's own writer that hands one in makes it from the op call.
        const writers = [...read(c.file).matchAll(/export async function (\w+)\(x: \{[^\n]*\bturn\?: TurnDoor/g)].map((m) => m[1]!)
        expect(writers, `${c.file}: the function that is handed the turn`).toHaveLength(1)
        const handed = files.flatMap((f) => [...read(f).matchAll(new RegExp(`\\b${writers[0]}\\((\\{[^\\n]*\\bturn\\b[^\\n]*)`, 'g'))]).filter((m) => !/^\{[^\n]*\bturn\?: /.test(m[1]!))
        expect(handed.length, `${writers[0]} is handed a turn somewhere`).toBeGreaterThan(0)
        for (const m of handed) expect(m[1], `${writers[0]}: its turn is the op call's`).toMatch(/\bturn: opTurn\(/)
        continue
      }
      if (/\brow\b/.test(c.door)) {
        // The row is the one the history keeps (endReplyRow reads it from the transcript): the last
        // streamed message may have none (a message of card lines alone folds into the reply before it).
        expect(read(c.file), `${c.file}: a mark's row comes from turn-lines-durable.ts endReplyRow, never a streamed id as it is`).toMatch(/\bendReplyRow\(/)
        expect(read(c.file), `${c.file}: a mark's row comes from turn-lines-durable.ts endReplyRow, never a streamed id as it is`).not.toMatch(/row:\s*input\.replyIds/)
        continue
      }
      expect(TIME_ONLY[c.file], `${c.file}: writtenByTurn(${c.door.slice(0, 80)}) names no op call and no reply row: pass row (turn-lines-durable.ts endReplyRow), or list it in TIME_ONLY with why its time places it`).toBeDefined()
    }
  })

  it('only a new thread, a new summary, or a move to answered or needs links', () => {
    const t = { reply: 'Two weeks.', state: 'answered' as const }
    expect(linkingWrite(undefined, t)).toBe(true)
    expect(linkingWrite(t, { ...t, reply: 'Ten days.' })).toBe(true)
    expect(linkingWrite({ reply: 'x', state: 'working' }, { reply: 'x', state: 'needs' })).toBe(true)
    expect(linkingWrite(t, { ...t })).toBe(false)
    expect(linkingWrite({ reply: 'x', state: 'answered' }, { reply: 'x', state: 'working' })).toBe(false)
    expect(linkingWrite(t, { ...t, reply: 'Ten days.', closed: { how: 'acked', at: '2026-01-01T00:00:00Z', by: 'human' } })).toBe(false)
    expect(linkingWrite(t, { ...t, reply: '' })).toBe(false)
  })
})
