/**
 * Every place that reads "no row in this server's queue" (`findQueuedMessage(` returning nothing) says
 * how it treats a row the leader handed to the host that runs the session, which is in no queue here
 * while it waits there (sessions/handed-holds.ts).
 *
 * 2026-11-29: the thread reply sweep read such a row as lost and sent his reply again under a new
 * row three times; each older row went into the session at its turn's end, and one click reached the
 * task four times. Fixed in org/thread-reply-rows.ts (the delivery ledger says where the row is).
 *
 * Each call site is enumerated from src/ by its file and enclosing function, and must be listed here
 * with one of:
 *  - `asks-host`: absence here sends nothing by itself; the host (or the ledger of what the host did)
 *    is asked first, and a host that cannot be asked never leads to a copy here;
 *  - `same-id`: it may send again, under the SAME row id; the host's queue takes a leader's row id
 *    once (session-message-queue.ts enqueueMessage `onceById`, written by handed-holds.ts
 *    queueLinesOnHost), so a second send of a row it holds or ran queues nothing there;
 *  - `no-resend`: absence is only read (an answer, a status); nothing is sent again from it.
 * A new caller fails here until it is listed, with its treatment checked below.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf-8')

type Treats = 'asks-host' | 'same-id' | 'no-resend'
const SITES: Record<string, { treats: Treats; how: string }> = {
  'src/core/org/thread-reply.ts noteSeenOnRows': { treats: 'no-resend', how: 'not here (a host, transit or the spool holds it): no note; nothing is sent again' },
  'src/core/org/thread-reply.ts sweepOnce': { treats: 'asks-host', how: 'not here: placed by the delivery ledger (placeUnplaced); waits while the ledger says it waits on the host; a resend takes back every row on the host first' },
  'src/core/org/thread-reply-rows.ts takeBackRow': { treats: 'asks-host', how: 'not here: taken back on the host that runs the session (withdrawOnHost)' },
  'src/core/sessions/send-now.ts sendQueuedNow': { treats: 'asks-host', how: 'not here: the host sends its own row (sendNowOnHost), never a copy here' },
  'src/web/routes/messages-v1.ts POST /messages/:id/send-now': { treats: 'asks-host', how: 'not here: the session whose host listed the row (sessionOfHostRow), then sendQueuedNow asks that host' },
  'src/core/sessions/reply-outbox.ts wentOut': { treats: 'same-id', how: 'an owed answer goes again under its own messageId: the host queue takes that id once' },
  'src/web/routes/session-send-v1.ts postSessionMessage': { treats: 'same-id', how: 'a phone repeat goes again under its clientMessageId: the host queue takes that id once' },
  'src/core/sessions/send-now.ts deliveryWaitOf': { treats: 'no-resend', how: 'a status read: a row the host holds reads as no longer queued here (null)' },
  'src/providers/daemon-connection.ts relayedRowOvertakenByStop': { treats: 'no-resend', how: 'answers the companion "not stopped" for a row not here' },
  'src/core/sessions/host-lifecycle.ts queuedRowOf': { treats: 'no-resend', how: 'the host\'s answer to its leader of where one row is (the reply sweep asks it a day on)' },
  'src/core/routines/trigger-fire-text.ts rowWasRead': { treats: 'no-resend', how: 'a read only: a row not here counts as read only when the delivery ledger says so; a row a host holds reads as unread, so the next fire is whole; nothing is sent again' },
  'src/web/routes/quick-input-v1.ts wentInSince': { treats: 'no-resend', how: 'answers a repeat of the quick bar "already delivered"; sends nothing again' },
}

/** The function, method or route that encloses line `i` of `lines`. */
function enclosing(lines: string[], i: number): string {
  for (let j = i; j >= 0; j--) {
    const l = lines[j]!
    const route = /\w+\.(get|post|put|patch|delete)\(\s*'([^']+)'/.exec(l)
    if (route) return `${route[1]!.toUpperCase()} ${route[2]}`
    const fn = /(?:^|\s)function\s+(\w+)\s*[(<]/.exec(l) ?? /^\s*(\w+):\s*async\s*\(/.exec(l)
    if (fn) return fn[1]!
  }
  return '(top level)'
}

function callSites(): Array<{ key: string; file: string; line: number }> {
  const out: Array<{ key: string; file: string; line: number }> = []
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { walk(p); continue }
      if (!e.name.endsWith('.ts')) continue
      const lines = fs.readFileSync(p, 'utf-8').split('\n')
      lines.forEach((l, i) => {
        if (!/findQueuedMessage\(/.test(l) || /^\s*(\/\/|\*|\/\*)/.test(l) || /function findQueuedMessage\(/.test(l)) return
        const file = path.relative(ROOT, p).split(path.sep).join('/')
        out.push({ key: `${file} ${enclosing(lines, i)}`, file, line: i + 1 })
      })
    }
  }
  walk(path.join(ROOT, 'src'))
  return out
}

/** The source from the call to the end of its window (where its treatment of absence is written). */
const after = (file: string, line: number, n = 40) => read(file).split('\n').slice(line - 1, line - 1 + n).join('\n')

describe('every reader of "no row here" says how it treats a row handed to a host', () => {
  const sites = callSites()

  it('each call site is listed, and each listed one still exists', () => {
    expect(sites.length).toBeGreaterThan(0)
    expect([...new Set(sites.map((s) => s.key))].sort()).toEqual(Object.keys(SITES).sort())
  })

  it('asks-host: the host (or the ledger of what it did) is asked before anything is sent', () => {
    for (const s of sites.filter((x) => SITES[x.key]?.treats === 'asks-host')) {
      expect(after(s.file, s.line), `${s.key} (${s.file}:${s.line})`).toMatch(/withdrawOnHost|sendNowOnHost|sessionOfHostRow|placeClaimed/)
    }
  })

  it('same-id: it sends under the same id, and the host queue takes a leader\'s row id once', () => {
    for (const s of sites.filter((x) => SITES[x.key]?.treats === 'same-id')) {
      expect(read(s.file), s.key).toMatch(/messageId: (owed\.messageId|clientMessageId)/)
    }
    const hand = read('src/core/sessions/handed-holds.ts')
    expect(hand.slice(hand.indexOf('export async function queueLinesOnHost('))).toMatch(/\{ id: l\.id, onceById: true \}/)
    const queue = read('src/core/session-message-queue.ts')
    expect(queue).toMatch(/opts\?\.onceById && opts\.id && fateOf\(s, opts\.id\) === 'taken'/)
  })

  it('no-resend: nothing is queued again from the absence', () => {
    for (const s of sites.filter((x) => SITES[x.key]?.treats === 'no-resend')) {
      expect(after(s.file, s.line, 12), s.key).not.toMatch(/sendMessageToSession|enqueueMessage|deliverToSession/)
    }
  })

  it('the thread reply sweep reads the ledger before it sends a claimed reply again', () => {
    const reply = read('src/core/org/thread-reply.ts')
    const sweep = reply.slice(reply.indexOf('async function sweepOnce('))
    expect(sweep).toMatch(/ledgerTrailsOf\(/)
    expect(reply.slice(reply.indexOf('async function placeClaimed('))).toMatch(/placeUnplaced\(/)
    const rows = read('src/core/org/thread-reply-rows.ts')
    // A resend takes back every row of the reply first, and waits when a host cannot be asked.
    expect(rows.slice(rows.indexOf('export async function placeUnplaced('))).toMatch(/takeBackAllRows\(rowsOf\(d\)/)
  })
})
