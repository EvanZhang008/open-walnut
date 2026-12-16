/**
 * Every exit that drops a host's record on its way to the leader's rows says so (or is named here
 * with why): the leader's channel (channel.ts attachLeaderChannel), its batch apply (session-tracker
 * applyHostChannelBatch), its resync ask (leader-side.ts askResync / resyncNow) and the host's answer
 * to that ask (host-emitter.ts resync).
 *
 * 2026-12-15: a session ran to its end on a host and never showed on the leader. Its rows were lost
 * on one of these paths, and none of the exits they could have left by logged anything, so the logs
 * of both machines could not say which. The class: every `continue` and every `return` (of
 * anything: nothing, null, [], an object) in one of those functions. Each passes only when its
 * statement calls one of its file's drop reporters (REPORTERS: noteDroppedRecords, a wrapper of it,
 * a session log line, a list the batch logs after its commit, or channel.ts broken(), which says its
 * reason and closes the link), else its line must be named below
 * with why. A reporter's sink (SINKS) or a named line that is gone fails too.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')

/** [file, the line that opens the function (its body opens at that line's last `{`)]. */
const TARGETS: Array<[string, string]> = [
  ['src/core/session-tracker.ts', 'export async function applyHostChannelBatch('],
  ['src/core/session-channel/channel.ts', 'export function attachLeaderChannel('],
  ['src/core/session-channel/leader-side.ts', 'function askResync('],
  ['src/core/session-channel/leader-side.ts', 'resyncNow(hostKey: string, sids: readonly string[]): void {'],
  ['src/core/session-channel/host-emitter.ts', 'async resync(sids) {'],
]

/** Exits that drop no record of a session, or one said elsewhere: [file, a piece of the line, why]. */
const NAMED_ON_PURPOSE: Array<[string, string, string]> = [
  ['src/core/session-tracker.ts', 'return raw ? decodeSessionRow(raw, out) : null;', 'the batch\'s row read: no row is no record'],
  ['src/core/session-tracker.ts', 'return { written, skipped, gone: [...gone], after, resync: [...resync]', 'the batch\'s answer, which names what it left out'],
  ['src/core/session-tracker.ts', 'if (named.has(id) || keep?.has(id) || leaderDroppedIn(handle, id)) continue;', 'a rows frame\'s sweep of rows it does not name: a row kept, no record dropped'],
  ['src/core/session-tracker.ts', 'if (te.seq <= after || gone.has(te.sid)) continue;', 'a turn end\'s mark of a record applied before or of a deleted session: the record itself is said by the step loop (applied_before, leader_deleted)'],
  ['src/core/session-tracker.ts', 'if (g.seq <= after || gone.has(g.sid)) continue;', 'the same for a held row\'s gone mark'],
  ['src/core/session-tracker.ts', 'if (!row || !hostOwns(row.host, hostId) || !judgedByHost(row)) continue;', 'a rows end\'s sweep of the leader\'s own rows the host did not name: a row gone, moved to another host since the ids were read, or judged by the leader is not this host\'s to settle; it carries no record of the host'],
  ['src/core/session-tracker.ts', 'if (plan.remove.length) { deleteSessionRowSqlite(handle, id); removed.push(id); continue; }', 'the same sweep: a row the host named gone is deleted, and the batch says it after its commit (rows the host no longer has were removed)'],
  ['src/core/session-tracker.ts', 'if (!plan.orphan.length) continue;', 'the same sweep: a row at rest with no pid is left as it is (planSnapshot), as the whole-frame sweep left it; no record of the host'],
  ['src/core/session-channel/channel.ts', 'if (typeof hostNow !== \'number\' || !Number.isFinite(hostNow)) return', 'a clock reading, no record'],
  ['src/core/session-channel/channel.ts', 'if (helloHead === null || !cursor || cursor.seq < helloHead) return', 'the caught-up note, no record'],
  ['src/core/session-channel/channel.ts', 'if (ackTimer || !cursor) return', 'an ack timer, no record'],
  ['src/core/session-channel/channel.ts', 'return {', 'the link\'s handlers (attachLeaderChannel\'s answer)'],
  ['src/core/session-channel/channel.ts', 'return { ...r, late: at - happenedAt > lateMs, happenedAt }', 'each record kept, with its time on this leader\'s clock'],
  ['src/core/session-channel/channel.ts', 'if (!open) return', 'a frame after this link closed: the host replays from the applied position on the next link, nothing is lost'],
  ['src/core/session-channel/channel.ts', 'if (waiting && waiting.length < COALESCE_MAX_FRAMES) { waiting.push(whole); return }', 'a facts frame joins the batch queued before it: applied with it, not dropped'],
  ['src/core/session-channel/channel.ts', 'if (fresh.length === 0) return', 'every record of the batch was at or below the position: said by the line before (at_or_below_position)'],
  ['src/core/session-channel/channel.ts', 'if (sids.length === 0) return', 'an ask for nothing'],
  ['src/core/session-channel/leader-side.ts', 'if (sids.length === 0) return', 'an ask for nothing'],
  ['src/core/session-channel/leader-side.ts', 'if (due.length === 0) return', 'every session was asked for within RESYNC_EVERY_MS: the ask stands (answered-rows.ts asks past it)'],
  ['src/core/session-channel/host-emitter.ts', 'if (want.size === 0) return', 'an ask for nothing'],
  ['src/core/session-channel/host-emitter.ts', 'if (!missing.delete(row.claudeSessionId)) continue', 'a row of the host the leader did not ask for'],
]

/** The calls that report a drop, per file: a statement reports one only through these. */
const REPORTERS: Record<string, RegExp[]> = {
  'src/core/session-tracker.ts': [/(?<![.\w])drop\(/, /(?<![.\w])skipped\.push\(/, /(?<![.\w])refused\.push\(/, /(?<![.\w])resync\.add\(/, /(?<![.\w])stale = true\b/, /(?<![.\w])log\.session\.(?:warn|info)\(/],
  'src/core/session-channel/channel.ts': [/(?<![.\w])dropped\(/, /(?<![.\w])noteDroppedRecords\(/, /(?<![.\w])o\.onLog\?\.\(/, /(?<![.\w])broken\(/],
  'src/core/session-channel/leader-side.ts': [/(?<![.\w])noteDroppedRecords\(/],
  'src/core/session-channel/host-emitter.ts': [/(?<![.\w])noteDroppedRecords\(/],
}

/** What the reporters above stand on: [file, a piece that must still be there, why]. */
const SINKS: Array<[string, string, string]> = [
  ['src/core/session-tracker.ts', "const drop = (reason: string, sid: string): void => { const l = dropped.get(reason);", 'drop() collects a reason and a session'],
  ['src/core/session-tracker.ts', "for (const [reason, sids] of dropped) noteDroppedRecords({ where: 'leader-batch'", 'and the batch says them after its commit'],
  ['src/core/session-tracker.ts', "if (skipped.length > 0) log.session.warn(", 'skipped changes are said'],
  ['src/core/session-tracker.ts', "if (counted.length > 0) noteRefusedSessions(hostId, counted, 'row');", 'refused sessions are said and raised'],
  ['src/core/session-tracker.ts', 'if (refusedAwaitingAnswer.length > 0) holdRefusedSessions(hostId, refusedAwaitingAnswer);', 'a refused row its start may still answer for is said, and raised if no answer names it'],
  ['src/core/session-tracker.ts', "resync: [...resync]", 'the batch answers with the rows to ask for; leader-apply.ts asks the host for each'],
  ['src/core/session-tracker.ts', "if (stale) log.session.info(", 'a stale rows frame is said'],
  ['src/core/session-channel/channel.ts', "noteDroppedRecords({ where: 'leader-channel', reason, hostId, sids, level", 'dropped() is noteDroppedRecords'],
  ['src/core/session-channel/channel.ts', "o.onLog?.('warn', 'session channel: the host broke the rows send; the link is closed and resumes from the last applied record', { hostId, why, ...data })", 'broken() says which break (why) and closes the link: nothing more of it applies, and the next link resumes from the stored position (a replay, or the rows first)'],
]

/** Every `continue` and every `return`. */
const EXIT = /\bcontinue\b|\breturn\b/gm

/** `text` with comments and string contents blanked, newlines and offsets kept. */
function codeOf(text: string): string {
  const out = text.split('')
  const blank = (i: number) => { if (out[i] !== '\n') out[i] = ' ' }
  const stack: Array<'tpl' | number> = []
  let i = 0
  let depth = 0
  while (i < text.length) {
    const c = text[i]
    const n = text[i + 1]
    if (c === '/' && n === '/') { while (i < text.length && text[i] !== '\n') blank(i++); continue }
    if (c === '/' && n === '*') { const end = text.indexOf('*/', i + 2); const stop = end < 0 ? text.length : end + 2; while (i < stop) blank(i++); continue }
    if (c === '\'' || c === '"') {
      i++
      while (i < text.length && text[i] !== c && text[i] !== '\n') { if (text[i] === '\\') blank(i++); blank(i++) }
      i++
      continue
    }
    if (c === '`' || (c === '}' && stack.length && stack[stack.length - 1] === depth)) {
      // A template: blanked up to its end or the next `${`, whose expression is code again.
      if (c === '}') { stack.pop(); depth-- }
      i++
      while (i < text.length && text[i] !== '`') {
        if (text[i] === '\\') { blank(i++); blank(i++); continue }
        if (text[i] === '$' && text[i + 1] === '{') { depth++; stack.push(depth); i += 2; break }
        blank(i++)
      }
      if (text[i] === '`') i++
      continue
    }
    if (c === '{') depth++
    else if (c === '}') depth--
    i++
  }
  return out.join('')
}

/** The function body opened on the line holding `marker`: [start, end) offsets in `code`. */
function bodyOf(text: string, code: string, marker: string): [number, number] {
  const at = text.indexOf(marker)
  if (at < 0) throw new Error(`marker not found: ${marker}`)
  const lineEnd = text.indexOf('\n', at)
  const open = code.lastIndexOf('{', lineEnd)
  let d = 0
  for (let j = open; j < code.length; j++) {
    if (code[j] === '{') d++
    else if (code[j] === '}' && --d === 0) return [open, j + 1]
  }
  throw new Error(`no end of body: ${marker}`)
}

/** The statement an exit at `pos` ends: its line, or the `if`/`else`/`catch` block it closes, from that block's `{`. */
function statementOf(code: string, from: number, pos: number): string {
  let d = 0
  for (let j = pos - 1; j >= from; j--) {
    if (code[j] === '}') d++
    else if (code[j] === '{') {
      if (d > 0) { d--; continue }
      const lineStart = code.lastIndexOf('\n', j) + 1
      const opener = code.slice(lineStart, j)
      if (/\b(?:if\s*\(|else\b|catch\b)/.test(opener) && !/=>\s*$|\b(?:for|while)\s*\(/.test(opener)) return code.slice(j, code.indexOf('\n', pos) < 0 ? code.length : code.indexOf('\n', pos))
      break
    }
  }
  const ls = code.lastIndexOf('\n', pos) + 1
  const le = code.indexOf('\n', pos)
  return code.slice(ls, le < 0 ? code.length : le)
}

interface Exit { file: string; line: number; text: string }

function unreportedExits(): { bad: Exit[]; all: Exit[] } {
  const bad: Exit[] = []
  const all: Exit[] = []
  for (const [file, marker] of TARGETS) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8')
    const code = codeOf(text)
    const lines = text.split('\n')
    const [start, end] = bodyOf(text, code, marker)
    const body = code.slice(start, end)
    for (const m of body.matchAll(EXIT)) {
      const pos = start + m.index
      const line = code.slice(0, pos).split('\n').length
      const exit = { file, line, text: lines[line - 1]!.trim() }
      all.push(exit)
      const statement = statementOf(code, start, pos)
      if ((REPORTERS[file] ?? []).some((re) => re.test(statement))) continue
      bad.push(exit)
    }
  }
  return { bad, all }
}

describe('every exit that drops a host\'s record on the way to the leader says so', () => {
  it('the scanner finds the exits it guards (a target that lost its function fails here)', () => {
    const { all } = unreportedExits()
    for (const [file] of TARGETS) expect(all.some((e) => e.file === file), file).toBe(true)
    // One exit each that reports and one named on purpose, so neither reading is vacuous.
    expect(all.some((e) => e.text.includes("drop('leader_deleted'"))).toBe(true)
    expect(all.some((e) => e.text.includes('if (ackTimer || !cursor) return'))).toBe(true)
  })

  it('reports the drop or is named on purpose with why', () => {
    const { bad } = unreportedExits()
    const named = (e: Exit) => NAMED_ON_PURPOSE.some(([f, piece]) => f === e.file && e.text.includes(piece))
    const offenders = bad.filter((e) => !named(e)).map((e) => `${e.file}:${e.line}  ${e.text}`)
    expect(offenders, 'a new exit drops a record without a word: log it (dropped-records.ts noteDroppedRecords) or name it in NAMED_ON_PURPOSE with why').toEqual([])
  })

  it('every reporter\'s sink is still in its file', () => {
    const gone = SINKS.filter(([f, piece]) => !fs.readFileSync(path.join(ROOT, f), 'utf8').includes(piece))
    expect(gone.map(([f, piece]) => `${f}: ${piece}`)).toEqual([])
  })

  it('every line named on purpose is still there, as an exit that does not report', () => {
    const { bad } = unreportedExits()
    const gone = NAMED_ON_PURPOSE.filter(([f, piece]) => !bad.some((e) => e.file === f && e.text.includes(piece)))
    expect(gone.map(([f, piece]) => `${f}: ${piece}`)).toEqual([])
  })
})
