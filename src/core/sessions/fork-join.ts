/**
 * A fork's history: what it inherits from its sources, then its own rows. ONE rule joins the two,
 * for every reader and every kind of fork. It imports one pure rule and nothing else, so it can be
 * run on the rows of real forks outside the server exactly as the server runs it.
 *
 * `claude --resume <source> --fork-session` copies the conversation the CLI holds into the fork's
 * transcript, ids kept, when the fork takes its first line. So a fork that ran holds, in file
 * order: its first sends, written before the copy was, the copy, its own turns. Such a send is
 * mostly the line the CLI queued it on (a `queue-…` row), and in some forks the message itself, a
 * user line under an id of its own; either way it is newer than the copy below it, and is called
 * a line the fork queued above its copy here. The copy is not what the source's panel shows:
 *   - it starts at the source's last compaction, not at its first row;
 *   - it leaves out what the CLI's own chain leaves out and the panel shows: a message taken
 *     mid-turn (shown at its queue line, which is not copied) and replies the chain dropped;
 *   - a line the CLI drained from several sends is one row in the copy and one row per send in
 *     the source, whose queue lines say where each send ends;
 *   - the source goes on after the fork, and those rows are not the fork's.
 *
 * The rule, by the ids the two share:
 *   1. nothing shared (the fork ran no turn, its rows are a later stretch of its transcript, or
 *      what it inherits is a later stretch of its source's): what is inherited, then the fork's
 *      rows. Nothing inherited that is newer than the fork's first row is the fork's: a source
 *      writes it after the fork began, so it is left out. The first row is the oldest row of the
 *      copy when lines the fork queued stand above it, and for an older page with no row it is
 *      the row its reader holds next. When that leaves nothing of what is inherited, the join says
 *      so (`earlierInSource`): the fork's earlier part, if it has one, is in its source, out of
 *      this read's reach;
 *   2. else the fork reads as its source reads up to the last row it copied, and as its own
 *      transcript reads after it:
 *      - what is inherited before the first copied row comes first;
 *      - from there the fork's rows follow in their own order, and an inherited row the fork did
 *        not copy stays after the row it followed;
 *      - nothing a source holds after the last copied row is the fork's: the source wrote it
 *        after the fork was made, or the fork took it back (a rewind), or it still waits there;
 *      - one message under two ids is one row: a send and the line it was drained into, a queue
 *        line of the source and a line of the copy with its words that is no older than it (a
 *        send is drained at or after it is queued);
 *      - a line the fork queued above its copy opens the fork's own part, or goes when the first
 *        messages there are those lines, delivered (each as it was sent, or several drained into
 *        one line);
 *      - the lines the CLI adds by itself as the fork starts (startLine) are the fork's own,
 *        though it stamps them a moment before the fork's first send is queued.
 * No message is there under two ids, and no row a source shows up to the fork's last copied row
 * is left out.
 *
 * Known gaps, each one but the last a row NOT shown that the fork's model may hold:
 *   - a message the source took mid-turn right before the fork was made, when no row of the copy
 *     follows it: the ids cannot tell it from a turn a rewind took back, and the copy keeps no
 *     line a parse draws for it;
 *   - a fork too long to read whole is read as its end and older pages, and only the page that
 *     reaches its start is joined with its sources: a row the fork did not copy is shown there up
 *     to the row its reader holds next (`next`; none past the page's last copied row when the
 *     reader does not name it), and one further down the copy is on no page;
 *   - a source read as a later stretch that begins with rows the copy lacks (a message taken
 *     mid-turn, a dropped reply) and shares no row with the fork: those rows are newer than the
 *     copy's first row and go with the rest of the stretch;
 *   - a line of the source that carries no time, when the two share no row: the parser
 *     (history-parse.ts) stamps such a line with the time it is read, so it reads as newer than the
 *     fork and goes. Only a row that reaches the join with no time, or one that does not parse,
 *     stays. No such line was among 45,803 rows of real sessions (2026-12-24);
 *   - an older page with no row of the fork, or only lines it queued, whose reader holds one of
 *     those lines next: its clock is when that line was sent, not when the copy below it begins,
 *     so a fork that holds its whole conversation can be told its earlier part is in its source
 *     (fork-prefix.ts sourceHoldsEarlier) until the next full read or delta says otherwise;
 *   - a source too long to read whole is read at the fork point for a reader that pages on into it
 *     (forkReadPoints, fork-prefix.ts): a row of it the fork did not copy that lies further up the
 *     copy than that read reaches is not shown, and a fork with no line queued above its copy (or
 *     one whose own start came on an older page) has its source read up to where the copy begins,
 *     so its divider and the lines it queued stand above the copy;
 *   - rows shown that are not the fork's, for a reader that does not read at the fork point (a page
 *     open since before 2026-12-24, the find) or a source that cannot be read there: in a fork of
 *     a fork whose middle one is read as a later stretch, the clock reads that stretch's first
 *     row, not when the middle one began, so what the first source wrote between the two still
 *     stands above it (fork-prefix.ts inheritedRows).
 *
 * 2026-12-23: three cases stood here (the copy found by the sources' last three rows, else by
 * their first three, else the two laid end to end), and a fourth for a source read as a window. A
 * fork of a compacted source that went on matched neither test: 15 forks on one machine showed
 * their sources whole, later turns included, and then their copy again.
 * 2026-12-24: a source too long to read whole is read as its end, which shares no row with a
 * fork made before that stretch began. 27 of 70 forks showed, above their own first message,
 * what their source wrote weeks after they were made (5,086 rows).
 */
import { joinedRun } from '../drained-sends.js'

/** A history row as the join reads it. */
export interface ForkRow {
  msgId?: string
  role?: string
  text?: string
  timestamp?: string
  /** A send the CLI drained into one line with others, shown as its own row: that line's id. */
  lineUuid?: string
  /** A user line nobody sent (the CLI's own). */
  injected?: boolean
  /** Who wrote a reply: the model's name, `<synthetic>` for one the CLI made up itself. */
  model?: string
}

export interface ForkJoinOptions<T> {
  /**
   * Two runs of rows as one parse of both reads them (history-parse.ts joinParsedRows). `of` is
   * given when `later` is not an array a parse made: the fork's rows with others put between
   * them, standing for the parse `of`.
   */
  join: (earlier: readonly T[], later: readonly T[], of?: readonly T[]) => T[]
  /** `own` is a later stretch of the fork's transcript: its first row may hold only the end of a reply. */
  window?: boolean
  /** `own` may stop before the fork's copy does (an older page): no row moves, and a boundary at its very end is not known. */
  page?: boolean
  /**
   * With `page`: the id of the row that follows `own` in the fork's transcript (the first one its
   * reader holds). When the fork copied that row too, the copy goes on past the page: what the
   * fork did not copy between the two closes the page, and the own part does not begin in it.
   */
  next?: string
  /** With `page`: the time of that row. A page with no row of the fork has none to read its clock from. */
  nextTime?: string
}

export interface ForkJoin<T> {
  messages: T[]
  /** Where the fork's own part begins in `messages`; absent when nothing is inherited or it is not known. */
  forkBoundaryIndex?: number
  /**
   * Rows were inherited and all of them are newer than the fork (case 1): what came before its
   * first row, if anything did, is in the source, above the stretch that was read. The rows cannot
   * tell a fork that holds its conversation from the first message: fork-prefix.ts
   * sourceHoldsEarlier asks the source's head.
   */
  earlierInSource?: true
  /**
   * The lines the fork queued above its copy, by id, and where the rows of its transcript begin
   * in `messages`. None of them is a row above the copy in what the fork shows, so a rewind that
   * named one as the last row it keeps (session-rewind.ts) keeps what is above that place.
   */
  queued?: { ids: string[]; above: number }
}

/** A user row shown at the line that queued it: history-parse.ts names it so, and a copy holds no such line. */
const queueLine = (m: ForkRow): boolean => m.role === 'user' && !!m.msgId?.startsWith('queue-')
/**
 * A message somebody sent, as it can stand above a fork's copy: on the line that queued it, or as
 * the user line itself under an id of its own. Never a line the CLI wrote for itself (a summary).
 * 2026-12-24: only a queue line counted. A real fork begins with its first send as a plain user
 * line, then its copy: its clock read that send's time, and the send stood above the copy.
 */
const sendLine = (m: ForkRow): boolean => m.role === 'user' && !m.injected
const timeOf = (m: ForkRow | undefined): number => (m?.timestamp ? Date.parse(m.timestamp) : NaN)
/** A reply the CLI made up itself, no model's: its line names `<synthetic>` as the model. */
const madeUp = (m: ForkRow | undefined): boolean => m?.role === 'assistant' && m.model === '<synthetic>'
/**
 * A line the CLI adds by itself when it starts on a conversation whose last turn was cut: the
 * reply it makes up ("No response requested."), and the line of its own that reply answers. It
 * writes them after the copy, as the fork starts.
 */
const startLine = (own: readonly ForkRow[], i: number): boolean =>
  madeUp(own[i]) || (own[i]?.role === 'user' && own[i]!.injected === true && madeUp(own[i + 1]))
const wordsOf = (m: ForkRow): string | undefined => (m.role === 'user' && m.text ? m.text.trim() : undefined)

/**
 * A line a fork queued before its copy was written: a send (sendLine) above a row of the copy and
 * newer than it. In a transcript that is no fork's, no line is newer than one below it.
 */
export const queuedAboveCopy = (line: ForkRow, below: ForkRow): boolean => sendLine(line) && timeOf(line) > timeOf(below)

/** Messages by their words, each with its time: one put in answers once, for a line no newer than it. */
function byWords(): { add: (words: string | undefined, at: number) => void; take: (words: string | undefined, since: number) => boolean } {
  const left = new Map<string, number[]>()
  return {
    add: (words, at) => {
      if (words === undefined) return
      const times = left.get(words)
      if (times) times.push(at)
      else left.set(words, [at])
    },
    // A time that is not known holds nothing back.
    take: (words, since) => {
      const times = words === undefined ? undefined : left.get(words)
      const k = times ? times.findIndex((at) => !(at < since)) : -1
      if (k >= 0) times!.splice(k, 1)
      return k >= 0
    },
  }
}

/**
 * The queued lines (`lines`, in queue order) that are NOT among `firsts`, the first messages that
 * follow them: one is delivered as a message with its words, and a run of them as the one line
 * the CLI drained them into (drained-sends.ts joinedRun).
 */
function undelivered(lines: readonly string[], firsts: readonly string[]): number[] {
  const left = lines.map((_, k) => k)
  for (const said of firsts) {
    const one = left.findIndex((k) => lines[k] === said)
    if (one >= 0) { left.splice(one, 1); continue }
    const run = joinedRun(left.map((k) => lines[k]!), said)
    if (run) left.splice(run[0], run[1] - run[0] + 1)
  }
  return left
}

/**
 * How many of a fork's first rows are lines it queued above its copy: its leading sends, up to the
 * first row older than the send above it, where the copy begins (`belowAt`: the time of the row
 * below them when the rows end with them). 0 when the first rows stand in the order they were
 * written: a copy can begin with a message of the user's too, and nothing above it is older.
 */
function linesAboveCopy(own: readonly ForkRow[], belowAt = NaN): number {
  let n = 0
  while (n < own.length && sendLine(own[n]!)) {
    n++
    if ((n < own.length ? timeOf(own[n]) : belowAt) < timeOf(own[n - 1])) return n
  }
  return 0
}

/**
 * The fork's first row, as an index into its own rows: past the lines it queued above an older
 * copy (their time is when they were sent; the copy below them begins long before) and past a row
 * that says no time. -1 when no row says. Where its conversation begins when nothing is inherited:
 * the lines above it are the fork's first sends, not the conversation's first message.
 */
export function forkFirstRow(own: readonly ForkRow[]): number {
  const lines = linesAboveCopy(own)
  const below = timeOf(own[lines])
  for (let i = 0; i < own.length; i++) {
    const t = timeOf(own[i])
    if (Number.isNaN(t) || (i < lines && t > below)) continue
    return i
  }
  return -1
}

/**
 * When the fork began, by its own rows: the time of its first row (forkFirstRow). An older page
 * with no row of the fork reads the row its reader holds next (`nextTime`). Undefined when no row
 * says. The clock of case 1, and of the question whether its source holds anything older
 * (fork-prefix.ts sourceHoldsEarlier).
 */
export function forkBeganAt(own: readonly ForkRow[], o: Pick<ForkJoinOptions<never>, 'page' | 'nextTime'> = {}): number | undefined {
  const first = forkFirstRow(own)
  if (first >= 0) return timeOf(own[first])
  const held = o.page && o.nextTime ? Date.parse(o.nextTime) : NaN
  return Number.isNaN(held) ? undefined : held
}

/**
 * Where a source too long to read whole is read for the fork (fork-prefix.ts): times as the fork's
 * transcript wrote them, in the order they are tried. The source is read up to one of them.
 *   - when the fork was made: the time of the first line it queued above its copy. The copy ends
 *     at the fork point, so a read of the source that ends here holds the rows the fork copied
 *     last, and rule 2 joins the two by their ids. It can end a little late (the source went on
 *     before the fork's first send, or its host's clock runs ahead): rule 2 leaves out what the
 *     source holds after the last row copied;
 *   - where the copy begins (forkBeganAt): for a fork with no such line, and when the first read
 *     shares no row with the fork. A read that ends here holds none of the copy: rule 1.
 * An older page (`page`) has only the second: it may hold the start of a long copy and none of its
 * end. A page with no row, or only lines the fork queued, reads the row its reader holds next.
 * 2026-12-24: forkBeganAt alone was the plan, and a read ending there shares no id with the copy,
 * which begins at the source's last compaction and not where the fork was made.
 */
export function forkReadPoints(own: readonly ForkRow[], o: Pick<ForkJoinOptions<never>, 'page' | 'nextTime'> = {}): string[] {
  const first = forkFirstRow(own)
  if (o.page) {
    const onlyQueued = linesAboveCopy(own, o.nextTime ? Date.parse(o.nextTime) : NaN) === own.length
    const at = onlyQueued ? o.nextTime : own[first]?.timestamp
    return at ? [at] : []
  }
  if (first < 0) return []
  const began = own[first]!.timestamp!
  const made = own.slice(0, first).find((m) => queuedAboveCopy(m, own[first]!))?.timestamp
  return made && made !== began ? [made, began] : [began]
}

/**
 * An older page of a fork that reached its start, from where its copy begins: without the lines the
 * fork queued above it (`nextTime`: the time of the row the page's reader holds after it). What that
 * reader is given when the fork's sources could not be read: it asks again before the first row it
 * holds, and a page asked before one of those lines has its sources read where that line was sent
 * (forkReadPoints), which is the end of a copy the reader already holds: nothing above the copy would
 * come. Left off, the lines come with the page asked next, which is read where the copy begins.
 */
export function fromCopyStart<T extends ForkRow>(own: readonly T[], nextTime?: string): T[] {
  return own.slice(linesAboveCopy(own, nextTime ? Date.parse(nextTime) : NaN))
}

export function joinFork<T extends ForkRow>(inherited: readonly T[], own: T[], o: ForkJoinOptions<T>): ForkJoin<T> {
  if (inherited.length === 0) return { messages: own }
  const place = new Map<string, number>()
  inherited.forEach((m, i) => { if (m.msgId !== undefined) place.set(m.msgId, i) })
  /** Where each of the fork's rows sits in what is inherited, or -1: the rows it copied. */
  const placeOf = own.map((m) => (m.msgId !== undefined ? place.get(m.msgId) ?? -1 : -1))
  const copied = new Set<string>()
  const ownAt = new Map<number, number>()
  let first = -1
  let last = -1
  let lo = -1
  let hi = -1
  let newest = -Infinity
  placeOf.forEach((p, i) => {
    if (p < 0) return
    copied.add(own[i]!.msgId!)
    ownAt.set(p, i)
    if (first < 0) first = i
    last = i
    if (lo < 0 || p < lo) lo = p
    if (p > hi) hi = p
    const t = timeOf(own[i])
    if (t > newest) newest = t
  })
  if (last < 0) {
    // Nothing shared: no id says where the fork left its source, so the clock does. The fork's
    // first row is its first message or the oldest row it copied, and a source wrote nothing the
    // fork holds after either. A row with no time the clock can read stays.
    const began = forkBeganAt(own, o)
    const mine = began === undefined ? inherited : inherited.filter((m) => !(timeOf(m) > began))
    return mine.length === 0 ? { messages: own, earlierInSource: true } : { messages: o.join(mine, own), forkBoundaryIndex: mine.length }
  }

  // The lines the fork queued before the CLI wrote its copy: sends above it, newer than all of it.
  const queued: number[] = []
  for (let i = 0; i < first; i++) if (sendLine(own[i]!) && timeOf(own[i]) > newest) queued.push(i)
  const queuedAt = queued.length > 0 ? timeOf(own[queued[0]!]) : NaN
  // An older page whose reader holds a copied row next: the copy goes on past the page, and
  // that row is the copy's too (a send drained into it is held by it).
  const nextAt = o.page && o.next !== undefined ? place.get(o.next) ?? -1 : -1
  if (nextAt >= 0) copied.add(o.next!)
  // The copy can end past the last row the two share (lines its source shows under other ids, or
  // not at all): what follows and is older than the fork's first queued line is still the copy.
  // With nothing queued, what is older than the newest row copied is: the fork's own rows are
  // newer than all of it (a compaction's kept rows stand after it in the copy).
  const copyUntil = queued.length > 0 ? queuedAt : newest
  let ownStart = nextAt >= 0 ? own.length : last + 1
  while (ownStart < own.length && timeOf(own[ownStart]) < copyUntil) ownStart++
  // The lines the CLI adds as the fork starts end what the clock took for the copy: it stamps them
  // a moment before the fork's first send is queued, and they are the fork's (2026-12-25: two real
  // forks showed "No response requested." above their divider). Not where the copy goes on past
  // the page: a row there is in the middle of it.
  if (nextAt < 0) while (ownStart > last + 1 && startLine(own, ownStart - 1)) ownStart--

  // The fork's queued lines open its own part, unless that part begins with them, delivered: as
  // many of its first messages as it queued. An older page may end before the copy does, so
  // there they stay where they are.
  const isQueued = new Set(queued)
  const moved = o.page ? new Set<number>() : isQueued
  const opening: T[] = []
  if (moved.size > 0) {
    const firsts: string[] = []
    for (let i = ownStart; i < own.length && firsts.length < queued.length; i++) {
      const said = own[i]!.injected ? undefined : wordsOf(own[i]!)
      if (said !== undefined) firsts.push(said)
    }
    for (const k of undelivered(queued.map((i) => wordsOf(own[i]!) ?? ''), firsts)) opening.push(own[queued[k]!]!)
  }

  // One message under two ids is one row: an inherited row is held by the copy when the copy has
  // its id, the line its send was drained into, or (a queue line) its words under an id of the
  // copy's own, on a line no older than it.
  const words = byWords()
  for (let i = 0; i < ownStart; i++) if (placeOf[i]! < 0 && !isQueued.has(i)) words.add(wordsOf(own[i]!), timeOf(own[i]))
  const heldByCopy = (row: T): boolean =>
    (row.msgId !== undefined && copied.has(row.msgId))
    || (row.lineUuid !== undefined && copied.has(row.lineUuid))
    || (queueLine(row) && words.take(wordsOf(row), timeOf(row)))

  // The inherited rows the fork did not copy, up to the last one it copied (an older page: up to
  // the copied row its reader holds next). Those before the first copied row come first (`head`);
  // each of the others goes after the fork's row it followed: the furthest of the rows copied
  // before it, since a compaction's kept rows stand after it in the copy and before it in the source.
  const head: T[] = []
  const after = new Map<number, T[]>()
  let followed = -1
  for (let p = 0, end = Math.max(hi, nextAt); p < end; p++) {
    const mine = ownAt.get(p)
    if (mine !== undefined) { followed = Math.max(followed, mine); continue }
    const row = inherited[p]!
    if (heldByCopy(row)) continue
    if (p < lo) { head.push(row); continue }
    const rows = after.get(followed)
    if (rows) rows.push(row)
    else after.set(followed, [row])
  }

  // What is inherited can begin later than the fork's rows do (a source read as a later stretch
  // of its transcript): then it goes before the first row the two share, not above rows older
  // than all of it.
  let above = -1
  for (let i = 0; i < first && above < 0; i++) if (!isQueued.has(i)) above = i
  const headLate = head.length > 0 && above >= 0 && timeOf(own[above]) < timeOf(head[0])
  // A window that begins with a copied reply may hold only the end of it: the inherited row is
  // the whole one. A message of the user's is one line, never cut, and the source may show the
  // sends drained into it as rows of their own.
  const wholeFirst = !!o.window && placeOf[0]! >= 0 && own[0]!.role !== 'user'

  const before = headLate ? [] : head
  const named = queued.length > 0 ? { queued: { ids: queued.map((i) => own[i]!.msgId!), above: before.length } } : {}
  /** No boundary for an older page that ends before the fork's own part begins. */
  const known = (boundary: number): { forkBoundaryIndex?: number } => (o.page && ownStart >= own.length ? {} : { forkBoundaryIndex: boundary })
  if (moved.size === 0 && after.size === 0 && !wholeFirst && !headLate) {
    return { messages: head.length === 0 ? own : o.join(head, own), ...known(head.length + ownStart), ...named }
  }
  const body: T[] = []
  let ownPart = -1
  const openOwnPart = (): void => { ownPart = body.length; body.push(...opening) }
  own.forEach((m, i) => {
    if (i === first && headLate) body.push(...head)
    if (i === ownStart) openOwnPart()
    if (moved.has(i)) return
    body.push(i === 0 && wholeFirst ? inherited[placeOf[0]!]! : m)
    const more = after.get(i)
    if (more) body.push(...more)
  })
  if (ownPart < 0) openOwnPart()
  return { messages: o.join(before, body, own), ...known(before.length + ownPart), ...named }
}
