/**
 * A queued line leaves its queue unsent only for a reason that keeps a person's words: someone
 * discarded that row, its words went (or go) by another line, or it carries no person's words.
 * Reading never consumes it.
 *
 * 2026-11-30: his card reply "re-cut the video ending" was held for the owner's running turn. The
 * owner's thread_list of ONE other thread marked it read and took its row back
 * (org-threads-v1.ts GET /tasks/:id/threads, then thread-reply.ts repliesReadByOwner): the session
 * never saw it, a status line rewrote that thread's summary as if it had answered him, and the task
 * admitted the miss 9.5 hours later. A read now only marks the reply seen (repliesSeenByOwner) and
 * its row still goes as his own message.
 *
 * Each call site in src/ of a primitive that takes a queued row out unsent is enumerated by its file
 * and enclosing function, and must be listed here with one of:
 *  - `discard`: someone pressed Discard (or a Stop) on that very row;
 *  - `went-another-way`: its words went, or go, by another line (a newer row of the same reply, the
 *    first line of a new conversation, the leader delivering a hand-over itself, a resend);
 *  - `walnut-own`: the row carries no person's words (a notice, a handover, a resume, a compaction);
 *  - `primitive`: a take-back helper itself; its callers are listed.
 * A new caller fails here until it is listed; a read (a GET route) is never a reason.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf-8')

const PRIMITIVES = ['deleteMessage', 'discardOnHost', 'takeBackRow', 'withdrawOnHost', 'takeBackAllRows', 'takeBackSpent', 'discardQueued', 'withdrawRelayedMessage', 'withdrawQueuedLines']

type Why = 'discard' | 'went-another-way' | 'walnut-own' | 'primitive'
const SITES: Record<string, { why: Why; how: string }> = {
  'src/core/org/handover-close.ts cancelHandovers': { why: 'walnut-own', how: 'an unread handover notice of a project that changed again' },
  'src/core/org/handover-close.ts keepOpen': { why: 'walnut-own', how: 'the unread handover notice of a lead kept open' },
  'src/core/org/thread-audit-outstanding.ts takeBackSent': { why: 'walnut-own', how: 'the thread check\'s own note, told again when it still stands' },
  'src/core/org/thread-reply-rows.ts withdrawOnHost': { why: 'primitive', how: 'asks the host that runs the session' },
  'src/core/org/thread-reply-rows.ts takeBackRow': { why: 'primitive', how: 'here, else on the host' },
  'src/core/org/thread-reply-rows.ts takeBackAllRows': { why: 'primitive', how: 'every row of a reply, before it is sent again' },
  'src/core/org/thread-reply-rows.ts placeUnplaced': { why: 'went-another-way', how: 'a reply whose row left unsent goes again under a new row' },
  'src/core/org/thread-reply.ts settleByRow': { why: 'went-another-way', how: 'a reply that went under one row: only its newer rows are taken back' },
  'src/core/org/thread-reply.ts takeBackSpent': { why: 'primitive', how: 'the newer rows settleByRow names' },
  'src/core/org/thread-reply.ts withdrawHostRows': { why: 'went-another-way', how: 'the sweep asks again for a newer row a host could not be asked about' },
  'src/core/sessions/auto-recover-env.ts dropMessage': { why: 'walnut-own', how: 'a restart\'s resume line that waited past its cap (a start death\'s line, the user\'s, is never dropped)' },
  'src/core/sessions/context-full-recovery.ts deleteQueued': { why: 'discard', how: 'its own resend note, on a Stop the person pressed' },
  'src/core/sessions/safeguard-switch.ts deleteQueued': { why: 'discard', how: 'its own resend note, on a Stop the person pressed' },
  'src/core/sessions/folder-gone.ts startFresh': { why: 'went-another-way', how: 'the rows rode the first line of the new conversation' },
  'src/core/sessions/handed-holds.ts queueLinesOnHost': { why: 'went-another-way', how: 'a hand-over that failed part-way: the leader delivers those lines itself' },
  'src/core/sessions/host-lifecycle.ts discardQueuedRow': { why: 'discard', how: 'a Discard of a row this host keeps' },
  'src/core/sessions/host-queue-rows.ts discardQueued': { why: 'discard', how: 'a Discard of a queued row, here or on its host' },
  'src/core/sessions/idle-compaction.ts dropRow': { why: 'walnut-own', how: 'an idle compaction\'s own row that never went' },
  'src/core/sessions/mobile-relay-ledger.ts withdrawMobileMessage': { why: 'discard', how: 'the companion withdraws a message its sender took back' },
  'src/core/sessions/session-extras.ts deleteSessionQueuedMessage': { why: 'discard', how: 'DELETE /sessions/:id/queue/:mid' },
  'src/core/sessions/subtask-notices.ts quietCompletedParent': { why: 'walnut-own', how: 'notices about subtasks of a completed parent' },
  'src/core/sessions/team-stop.ts stopTeam': { why: 'walnut-own', how: 'Walnut\'s notices about the subtasks of a stopped team' },
  'src/web/routes/session-chat.ts sendRpc': { why: 'discard', how: 'session:delete-queued' },
}

/** The function, method or route that encloses line `i` of `lines`. */
function enclosing(lines: string[], i: number): string {
  for (let j = i; j >= 0; j--) {
    const l = lines[j]!
    const route = /\w+\.(get|post|put|patch|delete)\(\s*'([^']+)'/.exec(l)
    if (route) return `${route[1]!.toUpperCase()} ${route[2]}`
    const fn = /(?:^|\s)function\s+(\w+)\s*[(<]/.exec(l) ?? /^\s*(?:async\s+)?(\w+):\s*async\s*\(/.exec(l) ?? /^\s*(?:private\s+|public\s+)?async\s+(\w+)\s*\(/.exec(l)
    if (fn) return fn[1]!
  }
  return '(top level)'
}

const CALL = new RegExp(`\\b(${PRIMITIVES.join('|')})\\(`)
const DEFINES = new RegExp(`function\\s+(${PRIMITIVES.join('|')})\\s*[(<]`)

function callSites(): Array<{ key: string; file: string; line: number }> {
  const out: Array<{ key: string; file: string; line: number }> = []
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { walk(p); continue }
      if (!e.name.endsWith('.ts')) continue
      const lines = fs.readFileSync(p, 'utf-8').split('\n')
      lines.forEach((l, i) => {
        if (!CALL.test(l) || /^\s*(\/\/|\*|\/\*)/.test(l) || DEFINES.test(l)) return
        const file = path.relative(ROOT, p).split(path.sep).join('/')
        out.push({ key: `${file} ${enclosing(lines, i)}`, file, line: i + 1 })
      })
    }
  }
  walk(path.join(ROOT, 'src'))
  return out
}

/** The body of `export async function name(` in `src`, to its closing line. */
function bodyOf(src: string, head: string): string {
  const start = src.indexOf(head)
  expect(start, head).toBeGreaterThanOrEqual(0)
  return src.slice(start, src.indexOf('\n}\n', start))
}

describe('a queued line leaves its queue unsent only for a reason that keeps a person\'s words', () => {
  const sites = callSites()

  it('each call site is listed with its reason, and each listed one still exists', () => {
    expect(sites.length).toBeGreaterThan(0)
    expect([...new Set(sites.map((s) => s.key))].sort(), 'a new place takes a queued row back: list it in SITES with why its words are not lost').toEqual(Object.keys(SITES).sort())
  })

  it('no read takes a row back: no GET route encloses a call', () => {
    for (const s of sites) expect(s.key, `${s.file}:${s.line}`).not.toMatch(/ GET /)
  })

  it('the owner reading its Threads only marks his replies seen: their rows still go', () => {
    const reply = read('src/core/org/thread-reply.ts')
    const seen = bodyOf(reply, 'export async function repliesSeenByOwner(')
    for (const p of PRIMITIVES) expect(seen).not.toContain(`${p}(`)
    expect(seen).not.toMatch(/state: 'delivered'|recordDelivery/)
    // Only the rows NEWER than the one that went are taken back: his words went under that one.
    expect(bodyOf(reply, 'async function settleByRow(')).toContain('rows.slice(rows.indexOf(qm) + 1)')
    // No read route marks anything: only the replies a thread_get answer showed whole are named, by the
    // op that built that answer (POST .../seen).
    const route = read('src/web/routes/org-threads-v1.ts')
    const reads = route.split(/(?=orgThreadsV1Router\.(?:get|post|patch|put|delete)\()/).filter((r) => r.startsWith('orgThreadsV1Router.get('))
    expect(reads.length).toBeGreaterThan(1)
    for (const r of reads) expect(r).not.toMatch(/repliesSeenByOwner\(/)
    expect(route).toMatch(/orgThreadsV1Router\.post\('\/tasks\/:id\/threads\/:thread\/seen'[\s\S]*?repliesSeenByOwner\(task\.id, id, messages\)/)
    expect(read('src/ops/org-threads.ts')).toMatch(/await markShownReplies\(id, t, result, args, call, caller\.answer\)/)
  })
})
