/**
 * What a person does to a session here through the cloud companion while it leads this host, beyond a
 * mode, a prompt's answer and a stop (`leader.control`, 'leader-control-v2'; docs/plan/walnut-control-plane.md
 * "Session controls while the Mac is away"):
 *
 *   interrupt  end the running turn and nothing else. The CLI's own `interrupt` line; never a signal
 *   queue      remove or reword a message the primary still queues for the session
 *
 * The primary does the same act once when it takes this host back: each is journaled as a `session-act`
 * record under the id its press was given. Until that record is taken the primary's queue still holds
 * the old words, and a primary that just woke may write them before it hears of the act. So this host
 * writes nothing for it into that session meanwhile (`holds`), and it sends again (SEND_AGAIN): the very
 * message that was removed or reworded waits as long as its record does, any other one a minute at most.
 *
 * A message whose delivery marker is in the session's stream is in the CLI already: it is no longer
 * queued, and a change of it is refused, as the primary refuses one.
 *
 * Self-contained: no imports.
 */

export type SessionActName = 'interrupt' | 'spoke' | 'queue-remove' | 'queue-edit'

/** A `session-act` record's own fields. */
export interface SessionActRecord {
  act: SessionActName
  sid: string
  actId: string
  requestedAt: string
  /** The queued message it changes: its row's id in the primary's queue, never a message this host delivered. */
  rowId?: string
  text?: string
  /** Who changed that message, as the companion names them; absent: an older one, and it is not known. */
  by?: string
}

/** The session's turn as this host folds it; null: no live process. */
export interface TurnNow {
  active: boolean
  /** A line was written into the running CLI and its turn has shown nothing yet. */
  lineWaits: boolean
  leftRunning: boolean
  lastResultAt: number | null
}

export interface SessionActDeps {
  now: () => number
  sleep: (ms: number) => Promise<void>
  /** One control_request to the CLI and its answer (live-settings-core.ts ask). */
  ask: (sid: string, prefix: string, request: Record<string, unknown>, timeoutMs: number) => Promise<{ wrote: 'ok' | 'not_found' | 'dead' | 'failed'; response: Record<string, unknown> | null }>
  turnOf: (sid: string) => TurnNow | null
  /** Which of `ids` have a delivery marker in the session's stream; `complete`: the whole stream was read. */
  markersOf: (sid: string, ids: string[]) => Promise<{ found: string[]; complete: boolean }>
  /** The message ids of the lines this host wrote under these uuids (daemon-core.ts recordLineWritten). */
  idsOfLines: (sid: string, uuids: string[]) => Promise<string[]>
  /** The primary of `home` takes `session-act` records. */
  taken: (home: string) => boolean
  /** Append one record; false when the journal did not take it. */
  journal: (home: string, record: SessionActRecord) => boolean
  /** Why the companion that asked `cmd` leads no more (its walnutId and epoch); null: it still does. */
  lost: (cmd: Record<string, unknown>) => { errorKind: string; error: string } | null
  /** The `session-act` records of `home` its primary has not taken yet, oldest first. */
  pending: (home: string) => SessionActRecord[]
  log: (level: 'info' | 'warn', msg: string, fields?: Record<string, unknown>) => void
}

export type SessionActAnswer =
  | { ok: true; fields: Record<string, unknown> }
  | { ok: false; error: string; errorKind: string }

/** Why the primary's write is not made now: the word it already sends again on (delivery-failure.ts BudgetCheckingError). */
export const SEND_AGAIN = 'budget_checking'

export function createSessionActs(deps: SessionActDeps) {
  const ACK_MS = 6_000
  const SETTLE_MS = 6_000
  const POLL_MS = 50
  const KEPT = 200
  /** A primary that names the kind and never takes the record does not lose the session: its other messages go after this. */
  const HOLD_MS = 60_000
  const BOOT_MS = 120_000
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  const MESSAGE_ID_RE = /^[A-Za-z0-9._:-]{1,200}$/
  const TEXT_MAX = 200_000

  /** Each press's answer by its id: a press asked again is answered, never made twice. */
  const presses = new Map<string, Promise<SessionActAnswer>>()
  /** The act of a session under way: the next one of it waits. */
  const running = new Map<string, Promise<unknown>>()
  /** Messages being written into a CLI now, and the turn number of each one's last write: a change must not cross one. */
  const writing = new Map<string, number>()
  const lastWrite = new Map<string, number>()
  let writes = 0
  const heldSince = new Map<string, number>()
  /** Sessions a message resumed: the last result there was, until the turn it starts has its own. */
  const begun = new Map<string, { at: number; lastResultAt: number | null }>()

  function keep<K, V>(map: Map<K, V>, key: K, value: V): void {
    map.delete(key)
    map.set(key, value)
    while (map.size > KEPT) map.delete(map.keys().next().value as K)
  }

  const no = (errorKind: string, error: string): SessionActAnswer => ({ ok: false, errorKind, error })
  const keyOf = (sid: string, messageId: string): string => sid + '\n' + messageId

  /** One act per press id, and one at a time per session. */
  function once(sid: string, actId: string, run: () => Promise<SessionActAnswer>): Promise<SessionActAnswer> {
    const before = presses.get(actId)
    if (before) return before
    const mine = (running.get(sid) ?? Promise.resolve()).catch(() => undefined).then(run)
    running.set(sid, mine)
    void mine.catch(() => undefined).then(() => { if (running.get(sid) === mine) running.delete(sid) })
    keep(presses, actId, mine)
    // A press that did not reach the CLI may be asked again under its own id.
    void mine.then((a) => { if (!a.ok) presses.delete(actId) }, () => { presses.delete(actId) })
    return mine
  }

  /** A turn is on its way though none shows: its line is in the CLI's pipe, or in a CLI that still boots. */
  function turnComes(sid: string, turn: TurnNow): boolean {
    const b = begun.get(sid)
    return turn.lineWaits || (!!b && b.lastResultAt === turn.lastResultAt && deps.now() - b.at < BOOT_MS)
  }

  async function interruptNow(home: string, sid: string, actId: string, requestedAt: string, cmd: Record<string, unknown>, lostNow: () => ReturnType<SessionActDeps['lost']>): Promise<SessionActAnswer> {
    // It may have waited behind another act of the session: the lead is asked for again where it acts.
    const lost = lostNow()
    if (lost) return no(lost.errorKind, lost.error)
    const person = cmd.person === true
    // Noted before it runs, as a stop is: a person's word that the session waits for his next one.
    if (person && deps.taken(home) && !deps.journal(home, { act: 'interrupt', sid, actId, requestedAt })) {
      deps.log('warn', 'leader.control: the interrupt could not be noted for the primary; it is made all the same', { sid, actId })
    }
    const turn = deps.turnOf(sid)
    if (!turn || (!turn.active && !turnComes(sid, turn))) {
      return { ok: true, fields: { interrupted: true, wasRunning: false, ...(turn?.leftRunning ? { leftRunning: true } : {}) } }
    }
    // A person's stop takes what waits in the CLI with it; one that makes room for a message leaves it in its order.
    const r = await deps.ask(sid, 'ldi-', { subtype: 'interrupt', cancel_queued: person }, ACK_MS)
    if (r.wrote === 'not_found' || r.wrote === 'dead') return { ok: true, fields: { interrupted: true, wasRunning: false } }
    if (r.wrote !== 'ok') return no('not_live', 'the session could not be reached')
    if (!r.response || r.response.subtype === 'error') return no('not_confirmed', 'interrupt: the session did not answer the interrupt')
    const receipt = (r.response.response && typeof r.response.response === 'object' ? r.response.response : {}) as { cancelled?: unknown }
    const uuids = Array.isArray(receipt.cancelled) ? receipt.cancelled.filter((u): u is string => typeof u === 'string') : []
    const cancelled = uuids.length > 0 ? await deps.idsOfLines(sid, uuids).catch(() => []) : []
    // The answer is no turn's end: the turn is over once it settled, or another one's result came.
    const until = deps.now() + SETTLE_MS
    for (;;) {
      const now = deps.turnOf(sid)
      if (!now || now.lastResultAt !== turn.lastResultAt || (!now.active && (!turnComes(sid, now) || cancelled.length > 0))) break
      if (deps.now() >= until) return no('not_confirmed', 'interrupt: the turn has not ended yet')
      await deps.sleep(POLL_MS)
    }
    deps.log('info', 'leader.control: the turn was interrupted for the companion', { sid, actId, person, cancelled: cancelled.length })
    return { ok: true, fields: { interrupted: true, wasRunning: true, ...(cancelled.length > 0 ? { cancelled } : {}) } }
  }

  /** `lost`: what the asker may have lost meanwhile; absent: the companion's lead, by the command's epoch. */
  function interrupt(home: string, sid: string, cmd: Record<string, unknown>, lost: () => ReturnType<SessionActDeps['lost']> = () => deps.lost(cmd)): Promise<SessionActAnswer> {
    const actId = typeof cmd.actId === 'string' && UUID_RE.test(cmd.actId) ? cmd.actId : ''
    const requestedAt = timeOf(cmd.requestedAt)
    if (!actId || !requestedAt) return Promise.resolve(no('bad_request', 'an interrupt needs actId and requestedAt'))
    return once(sid, actId, () => interruptNow(home, sid, actId, requestedAt, cmd, lost))
  }

  function timeOf(v: unknown): string {
    return typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v)) ? v : ''
  }

  async function queueNow(home: string, record: SessionActRecord & { rowId: string }, cmd: Record<string, unknown>): Promise<SessionActAnswer> {
    const key = keyOf(record.sid, record.rowId)
    const gone = no('refused', 'the message is no longer queued: it went into the session')
    let seen: { found: string[]; complete: boolean }
    for (;;) {
      if (writing.has(key)) return gone
      const before = writes
      seen = await deps.markersOf(record.sid, [record.rowId])
      if (seen.found.includes(record.rowId) || writing.has(key)) return gone
      // Written while the stream was read: read it again. From here to the record nothing else runs.
      if ((lastWrite.get(key) ?? 0) <= before) break
    }
    if (!seen.complete) return no('not_confirmed', 'queue: the session is too long to say whether the message went in')
    // Asked again after every wait: the primary may lead by now, and its own queue decides then.
    const lost = deps.lost(cmd)
    if (lost) return no(lost.errorKind, lost.error)
    if (record.act === 'queue-edit' && deps.pending(home).some((r) => r.act === 'queue-remove' && r.sid === record.sid && r.rowId === record.rowId)) {
      return no('not_found', 'the message was removed before this edit')
    }
    if (!deps.journal(home, record)) return no('not_confirmed', 'queue: the change could not be saved on this host')
    deps.log('info', 'leader.control: a queued message was changed for the companion', { sid: record.sid, actId: record.actId, act: record.act, messageId: record.rowId })
    return { ok: true, fields: { changed: true, messageId: record.rowId } }
  }

  /** `change`: 'remove', or 'edit' with `text`. Only for a primary that takes the record: another would send the old words. */
  function queue(home: string, sid: string, cmd: Record<string, unknown>): Promise<SessionActAnswer> {
    const actId = typeof cmd.actId === 'string' && UUID_RE.test(cmd.actId) ? cmd.actId : ''
    const requestedAt = timeOf(cmd.requestedAt)
    const messageId = typeof cmd.messageId === 'string' && MESSAGE_ID_RE.test(cmd.messageId) ? cmd.messageId : ''
    const edit = cmd.change === 'edit'
    if (!actId || !requestedAt || !messageId || (!edit && cmd.change !== 'remove')) {
      return Promise.resolve(no('bad_request', 'a queue change needs actId, requestedAt, messageId and change (remove or edit)'))
    }
    if (edit && (typeof cmd.text !== 'string' || !cmd.text.trim() || cmd.text.length > TEXT_MAX)) {
      return Promise.resolve(no('bad_request', 'an edit needs text'))
    }
    if (!deps.taken(home)) return Promise.resolve(no('primary_too_old', 'the primary does not take this change later'))
    return once(sid, actId, () => queueNow(home, {
      act: edit ? 'queue-edit' : 'queue-remove', sid, actId, requestedAt, rowId: messageId, ...(edit ? { text: cmd.text as string } : {}),
      ...(typeof cmd.by === 'string' && cmd.by.length <= 300 ? { by: cmd.by } : {}),
    }, cmd))
  }

  /**
   * Must a write of the primary into `sid`, carrying the messages `ids`, wait? True while an act of this
   * session is still in the journal its primary drains. The primary is told to send again, and by then it
   * knows of the act. A line with a message that was removed or reworded waits for as long as that record
   * does: the primary still holds the old words, and they are never written here.
   */
  function holds(home: string | undefined, sid: string, ids: readonly string[]): boolean {
    if (!home || !deps.taken(home)) return false
    const waiting = deps.pending(home).filter((r) => r.sid === sid)
    if (waiting.length === 0) return false
    const last = waiting[waiting.length - 1].actId
    const key = sid + '\n' + last
    const since = heldSince.get(key) ?? deps.now()
    keep(heldSince, key, since)
    const changed = waiting.some((r) => r.rowId !== undefined && ids.includes(r.rowId))
    if (!changed && deps.now() - since > HOLD_MS) return false
    deps.log('info', 'send: held until the primary has taken what a person did here meanwhile', { sid, actId: last, waiting: waiting.length, changed })
    return true
  }

  /**
   * A line for these messages goes into the CLI: a change of one of them waits for nothing and is refused.
   * `resumes`: the write starts the CLI, with the message as its first line.
   */
  async function around<T>(sid: string, ids: readonly string[], write: () => Promise<T>, resumes = false): Promise<T> {
    const keys = ids.map((id) => keyOf(sid, id))
    for (const k of keys) writing.set(k, (writing.get(k) ?? 0) + 1)
    try { return await write() } finally {
      for (const k of keys) {
        const left = (writing.get(k) ?? 1) - 1
        if (left > 0) writing.set(k, left); else writing.delete(k)
        keep(lastWrite, k, ++writes)
      }
      const turn = resumes ? deps.turnOf(sid) : null
      if (turn) keep(begun, sid, { at: deps.now(), lastResultAt: turn.lastResultAt })
    }
  }

  /** A person's words went in through the companion after his interrupt: the session no longer waits for them. */
  function spoke(home: string | undefined, sid: string): void {
    if (!home || !deps.taken(home)) return
    const mine = deps.pending(home).filter((r) => r.sid === sid && (r.act === 'interrupt' || r.act === 'spoke'))
    const last = mine[mine.length - 1]
    if (last?.act !== 'interrupt') return
    deps.journal(home, { act: 'spoke', sid, actId: last.actId, requestedAt: new Date(deps.now()).toISOString() })
  }

  /** The messages the primary of `home` still queues for `sid` that a person reworded here, in their new words: the last change of each counts. */
  function reworded(home: string, sid: string): Array<{ id: string; text: string; at: string }> {
    const last = new Map<string, SessionActRecord>()
    for (const r of deps.pending(home)) if (r.sid === sid && r.rowId !== undefined) last.set(r.rowId, r)
    return [...last.values()].flatMap((r) => r.act === 'queue-edit' && r.rowId && r.text !== undefined ? [{ id: r.rowId, text: r.text, at: r.requestedAt }] : [])
  }

  return { interrupt, queue, holds, around, spoke, reworded }
}

export type SessionActs = ReturnType<typeof createSessionActs>
