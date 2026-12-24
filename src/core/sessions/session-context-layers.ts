/**
 * What a task session reads, part by part, for the session's "What it reads" view
 * (GET /api/context/layers, experiment `session_context_layers`).
 *
 * The rule over every part (2026-12-11, the design reviews): the view shows what the session really
 * got, and says plainly when a number is a preview of now, when something is not recorded, and when
 * it depends on the message. Three groups, named by when their contents reach the session:
 *  - At its start: the prompt of its latest start (SessionRecord.appliedAppendSystemPrompt), a record,
 *    with which start stored it and when (appliedPromptLayers.by and .at: its first launch, or a
 *    restart that rebuilt it), split by the layer boundaries that start recorded (prompt-layers.ts
 *    splitByRecord), else by the blocks found word for word (splitByMatch). Beside it, for Main and a
 *    VP, what the startup hook reads back (providers/own-readback-hook.ts decides who gets it,
 *    own-readback.ts writes it), a preview: Walnut keeps no copy of what a start got. An engine that
 *    takes Walnut's start text another way (Codex's developer instructions, another ACP engine's first
 *    message) has no stored copy: one line says so;
 *  - With its messages, a preview of now: Walnut's tool instructions while its process has Walnut's
 *    tools (walnut-mount-verdict.ts walnutMountHad, the send path's own reading), the hints any next
 *    message would carry, planned by the send pipeline itself (hints/hint-send.ts
 *    previewNextSendHints, never committed), and the queue's changed-instructions notice when one is
 *    due, in its exact words and with when it rides (instruction-notice.ts previewInstructionNotice).
 *    What only a message's own words call for (a Thread filing note, a hint a message asks for) is
 *    named, never shown as present or as nothing; what each hint was last told is the record
 *    (hintState.told);
 *  - After a compaction, a preview of now, for a session that runs Walnut's compaction hooks, by the
 *    checks its spawn makes (Claude Code, not a slim profile; open items not for a subagent's lane;
 *    each hook's own switch on this server): what they would put in if it compacted now
 *    (open-items.ts collectOpenItems in its preview mode, the instruction parts, own-readback.ts).
 * Every preview tells three states apart: a part read, a read that did not finish (a gap: what and
 * why; a group with some is partial, with only gaps unavailable), and nothing due.
 * Its first request's input tokens, measured from its engine's usage record where it keeps one (the
 * Claude Code transcript; engine-registry.ts firstRequestUsage), stand alone: nothing is subtracted
 * from a past total; when they cannot be read, the reason is named, and an engine with no such
 * record is named as not measured.
 *
 * Read-only: every read here records nothing as told. Every read that can wait has a deadline.
 */
import fsp from 'node:fs/promises'
import type { SessionRecord, Task } from '../types.js'
import type { EngineCapabilities } from '../agents/engine-registry.js'
import { withDeadline } from '../../lib/with-deadline.js'
import { log } from '../../logging/index.js'
import { isStandingLineKind } from '../hints/standing-lines.js'
import { PROMPT_LAYERS, promptStartOf, splitByMatch, splitByRecord, type LayerSlice } from './prompt-layers.js'

/** A part beside the prompt, as Walnut would send it now. */
export interface ContextPart {
  id: string
  name: string
  /** Who writes it and when it goes out, in a few words. */
  source: string
  chars: number
  text: string
  /** Some of what makes it up could not be read: which, and why (the row shows what was read). */
  partial?: string
}

/** Why the first request's size is not shown: each its own words in the view. */
export type FirstRequestUnread =
  /** Its engine keeps no usage this view can read (engine-registry.ts firstRequestUsage). */
  | 'engine'
  /** Its transcript is on another machine, which is not read for this. */
  | 'remote'
  /** No folder recorded, or one whose transcript path cannot be named. */
  | 'no-path'
  /** No transcript file at its path. */
  | 'missing'
  /** Its transcript is archived (`<sid>.jsonl.gz`): not restored for this read. */
  | 'archived'
  /** The file was read to its end and records no request usage (no proof no request was made). */
  | 'no-usage'
  /** The bounded read of its head found no request usage. */
  | 'bounded'
  /** The read ran past its deadline. */
  | 'timeout'
  /** The read failed. */
  | 'failed'

/**
 * A read a preview needed that did not finish: what it was, and why. A group with gaps is partial
 * (some parts shown) or unavailable (none); a group with none and no parts has nothing due. The three
 * are never shown as one another (2026-12-12 design review: a timed-out read read as "nothing").
 */
export interface ReadGap { what: string; why: 'timed out' | 'failed' }

export interface SessionContextLayers {
  sessionId: string
  taskId?: string
  /** Its task's title, which the view's pinned subtitle names. */
  taskTitle?: string
  engine: string
  /** The engine's name as the user reads it. */
  engineName: string
  /** At its start: a record. */
  start: {
    /** The stored start prompt is there to split (a session started before Walnut stored it has none). */
    stored: boolean
    promptChars: number
    /** recorded: by the start's own boundaries; matched: only blocks found word for word are named; whole: one row. */
    split: 'recorded' | 'matched' | 'whole'
    layers: LayerSlice[]
    /** Which start stored it (its first launch, or a restart that rebuilt it) and when; absent when not recorded. */
    by?: 'launch' | 'restart'
    at?: string
    /** The engine took Walnut's start text another way, kept nowhere: how, in a few words. */
    notRecorded?: string
    /** What the startup hook reads back when a new conversation starts (Main, a VP): a preview, no copy is kept. */
    startup?: ContextPart
    /** The startup hook runs for this session (so an absent `startup` with no gap reads back nothing now). */
    startupHooked: boolean
    gaps: ReadGap[]
  }
  /** With its messages: a preview of now, and when each hint was last told (a record). */
  messages: {
    parts: ContextPart[]
    told: Array<{ kind: string; name: string; at: string }>
    /** Added only when a message calls for it: named, never shown as present or as nothing. */
    conditional: string[]
    /**
     * The queue's changed-instructions notice (instruction-notice.ts): due now (its row is in `parts`,
     * id `notice`, with when it rides), none due, or not read (a gap says why).
     */
    notice: 'due' | 'none' | 'unread'
    gaps: ReadGap[]
  }
  /**
   * After a compaction: a preview of now. `hooked` false when this session gets no note from Walnut
   * after one (its engine runs no hooks, or every hook is switched off on this server: `off` names them).
   */
  compaction: { lastAt?: string; hooked: boolean; off: string[]; parts: ContextPart[]; gaps: ReadGap[] }
  /** The first request's input tokens (input, cache write and cache read), when known: measured. */
  firstRequest?: { tokens: number }
  /** Why the first request is not known. */
  firstRequestUnread?: FirstRequestUnread
}

const COMPOSE_MS = 4_000
const READ_MS = 3_000
/** The compaction hook's own deadline is 20 s (compact-open-items-hook.ts); the preview waits less. */
const HOOK_MS = 6_000
/** How much of the transcript's head is read for its first request: a few lines. */
const HEAD_BYTES = 512 * 1024

type Read<T> = { ok: true; value: T } | { ok: false; gap: ReadGap }

/** One read with its deadline: its value, or a gap that names it and why it is missing. */
async function attempt<T>(what: string, p: Promise<T>, ms: number): Promise<Read<T>> {
  return withDeadline<Read<T>>(p.then((value) => ({ ok: true as const, value }), (error: unknown) => {
    log.web.debug('session context layers: part not read', { what, error: String(error) })
    return { ok: false as const, gap: { what, why: 'failed' as const } }
  }), ms, () => ({ ok: false as const, gap: { what, why: 'timed out' as const } }))
}

/** The engine's transcript head on this machine: its first main-loop request's usage, or why it is not there. */
export async function firstRequestTokens(record: Pick<SessionRecord, 'claudeSessionId' | 'cwd' | 'host' | 'judge'>): Promise<{ tokens: number } | { unread: FirstRequestUnread }> {
  const { execHostOf } = await import('./session-row-owner.js')
  if (execHostOf(record)) return { unread: 'remote' }
  if (!record.cwd) return { unread: 'no-path' }
  const { canonicalJsonlPath, isSafeForProjectEncoding } = await import('../session-file-reader.js')
  if (!isSafeForProjectEncoding(record.cwd)) return { unread: 'no-path' }
  const file = canonicalJsonlPath(record.claudeSessionId, record.cwd)
  const fh = await fsp.open(file, 'r').catch(() => null)
  // An archived transcript is not restored for a look: the view says it is archived.
  if (!fh) return { unread: await fsp.stat(`${file}.gz`).then(() => 'archived' as const, () => 'missing' as const) }
  try {
    const buf = Buffer.alloc(HEAD_BYTES)
    const { bytesRead } = await fh.read(buf, 0, HEAD_BYTES, 0)
    const lines = buf.subarray(0, bytesRead).toString('utf8').split('\n')
    // The last line may be cut by the read: only whole lines are read.
    const cut = bytesRead === HEAD_BYTES
    if (cut) lines.pop()
    for (const line of lines) {
      if (!line.includes('"usage"')) continue
      let row: { type?: string; isSidechain?: boolean; message?: { usage?: Record<string, unknown> } }
      try { row = JSON.parse(line) } catch { continue }
      if (row.type !== 'assistant' || row.isSidechain || !row.message?.usage) continue
      const u = row.message.usage
      const n = (k: string) => (typeof u[k] === 'number' ? (u[k] as number) : 0)
      const total = n('input_tokens') + n('cache_creation_input_tokens') + n('cache_read_input_tokens')
      if (total > 0) return { tokens: total }
    }
    return { unread: cut ? 'bounded' : 'no-usage' }
  } finally {
    await fh.close().catch(() => undefined)
  }
}

const part = (id: string, name: string, source: string, text: string): ContextPart => ({ id, name, source, chars: text.length, text })

/** How an engine that keeps no stored prompt took Walnut's start text (engine-registry.ts startTextChannel). */
function notRecordedOf(caps: { startTextChannel: string; displayName: string }): string | undefined {
  if (caps.startTextChannel === 'system-prompt') return undefined
  return caps.startTextChannel === 'developer-instructions'
    ? `${caps.displayName} took Walnut's start text as its developer instructions when it started. Walnut keeps no copy of it, so its parts are not shown.`
    : `${caps.displayName} took Walnut's start text with its first message. Walnut keeps no copy of it, so its parts are not shown.`
}

async function startLayers(record: SessionRecord, task: Task | undefined, caps: EngineCapabilities): Promise<SessionContextLayers['start']> {
  const runtimeKind = caps.runtimeKind
  const stored = record.appliedAppendSystemPrompt ?? ''
  const notRecorded = stored ? undefined : notRecordedOf(caps)
  const startupHooked = !!task && await ownReadbackHookedHere(record, stored, runtimeKind)
  const gaps: ReadGap[] = []
  let startup: ContextPart | undefined
  if (startupHooked) {
    const { ownReadbackText } = await import('./own-readback.js')
    const read = await attempt('What its startup hook reads back', ownReadbackText(task!, 'startup'), READ_MS)
    if (!read.ok) gaps.push(read.gap)
    else if (read.value) startup = part('own-startup', 'Its own MEMORY.md, skills and recent work',
      'The startup hook reads these back when a new conversation starts, not when a restart resumes it. Walnut keeps no copy of what its last start got: this is what a start now would get', read.value)
  }
  const extra = { ...(notRecorded ? { notRecorded } : {}), ...(startup ? { startup } : {}), startupHooked, gaps }
  if (!stored) return { stored: false, promptChars: 0, split: 'whole', layers: [], ...extra }
  const when = promptStartOf(stored, record.appliedPromptLayers) ?? {}
  const recorded = splitByRecord(stored, record.appliedPromptLayers)
  if (recorded) return { stored: true, promptChars: stored.length, split: 'recorded', layers: recorded, ...when, ...extra }
  // No boundaries of its own: today's blocks for this task, found word for word.
  const composed = await attempt('Today\'s parts, to name its own', (async () => {
    const { composeSessionContext } = await import('./session-context.js')
    return (await composeSessionContext(record.taskId ?? '', record.host, { ...(task ? { task } : {}), subagentModel: record.subagentModel })).composed
  })(), COMPOSE_MS)
  // Not read: the stored prompt still shows, whole, as one row (its split says why); not a gap of a preview.
  const blocks = composed.ok ? composed.value.blocks : []
  return { stored: true, promptChars: stored.length, split: composed.ok ? 'matched' : 'whole', layers: splitByMatch(stored, blocks), ...when, ...extra }
}

/**
 * The own readback a session's start gets, when its spawn gives it the hook: the spawn's own decision
 * (providers/own-readback-hook.ts ownReadbackHooks, from the role its prompt states, and its switch
 * on this server), on an engine that runs Walnut's hooks (Claude Code, not a slim profile:
 * claude-session-settings.ts).
 */
async function ownReadbackHookedHere(record: SessionRecord, stored: string, runtimeKind: string): Promise<boolean> {
  if (runtimeKind !== 'native' || record.profile?.slim || !stored) return false
  const [{ ownReadbackHooks }, { orgRoleOfPrompt }] = await Promise.all([
    import('../../providers/own-readback-hook.js'),
    import('../org/org-prompt-role.js'),
  ])
  return ownReadbackHooks(orgRoleOfPrompt(stored), stored) !== null
}

/** When the queue's changed-instructions notice rides, in a few words (instruction-notice.ts instructionNoticeForSession's apply). */
const NOTICE_RIDES = 'Due now. It leads the next message from you, a task or a trigger, never Walnut\'s own notes alone, and only while no other message on its way carries one'
const NOTICE_HELD = 'Due, and held: a notice already sent is being recorded as told, so the message after that carries this one'

/** With its messages, now: the tool instructions, the hints any next message would carry and the notice that is due (never committed). */
async function messageParts(record: SessionRecord): Promise<SessionContextLayers['messages']> {
  const parts: ContextPart[] = []
  const gaps: ReadGap[] = []
  const { walnutMountHad } = await import('./walnut-mount-verdict.js')
  if (walnutMountHad(record)) {
    const { walnutMcpInstructions } = await import('../../mcp/instructions.js')
    const def = PROMPT_LAYERS.find((l) => l.id === 'mcp')!
    parts.push(part('mcp', def.name, 'Walnut\'s tool server; the engine puts them in the system prompt of every request', walnutMcpInstructions()))
  }
  const [{ previewNextSendHints }, { previewInstructionNotice }, { effectiveHints }] = await Promise.all([
    import('../hints/hint-send.js'), import('./instruction-notice.js'), import('../hints/hint-registry.js'),
  ])
  const [hints, noticeRead, configRead] = await Promise.all([
    // A message with no words of its own: what the pipeline adds to any message now, never sent.
    attempt('The hints its next message would carry', previewNextSendHints(record.claudeSessionId, record), READ_MS),
    attempt('The changed-instructions notice', previewInstructionNotice(record.claudeSessionId), READ_MS),
    attempt('The hint settings (names below are the defaults)', import('../config-manager.js').then((m) => m.getConfig()), READ_MS),
  ])
  for (const r of [hints, noticeRead, configRead]) if (!r.ok) gaps.push(r.gap)
  const all = effectiveHints(configRead.ok ? configRead.value : null)
  const labels = new Map(all.map((h) => [h.kind, h.label]))
  const name = (kind: string) => labels.get(kind) ?? kind
  const carriedHints = hints.ok ? hints.value : []
  for (const h of carriedHints) parts.push(part(`hint-${h.kind}`, name(h.kind), 'A message hint, added to the message it rides', h.text))
  const notice = !noticeRead.ok ? 'unread' : noticeRead.value ? 'due' : 'none'
  if (noticeRead.ok && noticeRead.value) {
    parts.push(part('notice', 'Changed default instructions', noticeRead.value.held ? NOTICE_HELD : NOTICE_RIDES, noticeRead.value.text))
  }
  const carried = new Set(carriedHints.map((h) => h.kind))
  const told = Object.entries(record.hintState?.told ?? {})
    .filter(([kind, t]) => !carried.has(kind) && !isStandingLineKind(kind) && !!t.at && Date.parse(t.at) > 0)
    .map(([kind, t]) => ({ kind, name: name(kind), at: t.at }))
    .sort((a, b) => b.at.localeCompare(a.at))
  // What a message's own words decide: the preview plans none of them. Not named while the hints'
  // plan could not be read: which are carried already is not known then.
  const waiting = hints.ok ? all.filter((h) => h.enabled && !carried.has(h.kind)) : []
  const asked = waiting.filter((h) => h.triggers.includes('on_request')).map((h) => h.label)
  const conditional = [
    ...(asked.length ? [`${asked.join(', ')} (when a message asks for ${asked.length === 1 ? 'it' : 'them'})`] : []),
    ...waiting.filter((h) => h.kind === 'threads').map((h) => `${h.label} (when your words are filed as one of its Threads)`),
  ]
  return { parts, told, conditional, notice, gaps }
}

/**
 * Which of Walnut's compaction hooks this session runs, with the checks its spawn makes
 * (claude-session-settings.ts: none for a slim profile; session-settings-hooks.ts: no open items
 * for a subagent's lane; compact-open-items-hook.ts and own-readback-hook.ts: each one's switch on
 * this server), on an engine that runs Walnut's hooks at all.
 */
async function compactionHooks(record: SessionRecord, runtimeKind: string): Promise<{ engine: boolean; openItems: boolean; ownReadback: boolean; off: string[] }> {
  if (runtimeKind !== 'native' || record.profile?.slim) return { engine: false, openItems: false, ownReadback: false, off: [] }
  const [{ isSubagentLane }, { compactOpenItemsHooks }] = await Promise.all([
    import('../subagents/types.js'), import('../../providers/compact-open-items-hook.js'),
  ])
  const off: string[] = []
  const lane = !isSubagentLane(record.lane)
  const switchedOn = compactOpenItemsHooks() !== null
  if (lane && !switchedOn) off.push('Walnut\'s note after a compaction')
  const ownReadback = await ownReadbackHookedHere(record, record.appliedAppendSystemPrompt ?? '', runtimeKind)
  return { engine: true, openItems: lane && switchedOn, ownReadback, off }
}

/** After a compaction, now: the main hook's text, the instruction parts' hooks, and the own readback, each only while its hook is on. */
async function compactionParts(record: SessionRecord, task: Task | undefined, hooks: { openItems: boolean; ownReadback: boolean }): Promise<{ parts: ContextPart[]; gaps: ReadGap[] }> {
  const out: ContextPart[] = []
  const gaps: ReadGap[] = []
  if (!task) return { parts: out, gaps: [{ what: 'Its task', why: 'failed' }] }
  const sid = record.claudeSessionId
  const now = Date.now()
  if (hooks.openItems) {
    const { collectOpenItems } = await import('./open-items.js')
    const { INSTRUCTION_HOOK_PARTS } = await import('./instruction-hook-parts.js')
    const { WORDS_HOOK_PARTS } = await import('./user-words-readback.js')
    const { MORE_HOOK_PARTS } = await import('./restatement-parts.js')
    const morePieces = Promise.all(Array.from({ length: MORE_HOOK_PARTS }, (_, i) =>
      attempt(`Walnut\'s note after a compaction, the rest, part ${i + 1} of ${MORE_HOOK_PARTS}`, collectOpenItems(sid, now, { afterCompaction: true, morePart: i + 1, moreOf: MORE_HOOK_PARTS, preview: true }), HOOK_MS)))
    // His own words, in hooks of theirs (user-words-readback.ts).
    const wordsPieces = Promise.all(Array.from({ length: WORDS_HOOK_PARTS }, (_, i) =>
      attempt(`Your words in this task, part ${i + 1} of ${WORDS_HOOK_PARTS}`, collectOpenItems(sid, now, { afterCompaction: true, wordsPart: i + 1, wordsOf: WORDS_HOOK_PARTS, preview: true }), HOOK_MS)))
    // The hooks every Claude Code session gets (compact-open-items-hook.ts): the main one, then one per part.
    const [main, ...pieces] = await Promise.all([
      attempt('Walnut\'s note after a compaction', collectOpenItems(sid, now, { afterCompaction: true, parts: INSTRUCTION_HOOK_PARTS, wordsParts: WORDS_HOOK_PARTS, moreParts: MORE_HOOK_PARTS, preview: true }), HOOK_MS),
      ...Array.from({ length: INSTRUCTION_HOOK_PARTS }, (_, i) =>
        attempt(`Changed default instructions, part ${i + 1} of ${INSTRUCTION_HOOK_PARTS}`, collectOpenItems(sid, now, { afterCompaction: true, part: i + 1, of: INSTRUCTION_HOOK_PARTS, preview: true }), HOOK_MS)),
    ])
    if (!main.ok) gaps.push(main.gap)
    else if (main.value.text) out.push(part('hook', 'Walnut\'s note after a compaction', 'Its open work, its place, the message hints and more, read again', main.value.text))
    const more = await morePieces
    gaps.push(...more.flatMap((p) => (p.ok ? [] : [p.gap])))
    const rest = more.map((p) => (p.ok ? p.value.text ?? '' : '')).filter(Boolean).join('\n\n')
    if (rest) out.push(part('more', 'The rest of Walnut\'s note', 'What the note had no room for, in hooks of its own', rest))
    const words = await wordsPieces
    gaps.push(...words.flatMap((p) => (p.ok ? [] : [p.gap])))
    const said = words.map((p) => (p.ok ? p.value.text ?? '' : '')).filter(Boolean).join('\n\n')
    if (said) out.push(part('words', 'Your words in this task', 'What you wrote here, in your own words, read back whole', said))
    const missing = pieces.flatMap((p) => (p.ok ? [] : [p.gap]))
    gaps.push(...missing)
    const changed = pieces.map((p) => (p.ok ? p.value.text ?? '' : '')).filter(Boolean).join('\n\n')
    if (changed) {
      out.push({ ...part('instructions', 'Changed default instructions', 'What Walnut\'s default instructions say now that its start prompt does not', changed),
        ...(missing.length ? { partial: `${missing.map((g) => `${g.what.replace(/^Changed default instructions, /, '')} ${g.why}`).join('; ')}` } : {}) })
    }
  }
  if (hooks.ownReadback) {
    const { ownReadbackText } = await import('./own-readback.js')
    const own = await attempt('Its own MEMORY.md, skills and recent work', ownReadbackText(task, 'compact', now), READ_MS)
    if (!own.ok) gaps.push(own.gap)
    else if (own.value) out.push(part('own-readback', 'Its own MEMORY.md, skills and recent work', 'What it keeps for itself, read back', own.value))
  }
  return { parts: out, gaps }
}

export async function readSessionContextLayers(record: SessionRecord): Promise<SessionContextLayers> {
  const { engineCaps } = await import('../agents/engine-registry.js')
  const caps = engineCaps(record.engine)
  const taskRead = record.taskId
    ? await attempt('Its task', import('../task-manager.js').then((m) => m.getTask(record.taskId!)), READ_MS)
    : null
  const task: Task | undefined = taskRead?.ok ? taskRead.value : undefined
  const hooks = await compactionHooks(record, caps.runtimeKind)
  const hooked = hooks.openItems || hooks.ownReadback
  const [start, messages, compaction, first] = await Promise.all([
    startLayers(record, task, caps),
    messageParts(record),
    hooked ? compactionParts(record, task, hooks) : Promise.resolve({ parts: [], gaps: [] }),
    // Measured only where its engine keeps a usage this view reads (engine-registry.ts firstRequestUsage).
    caps.firstRequestUsage === 'transcript'
      ? attempt('first request', firstRequestTokens(record), READ_MS).then((r) => (r.ok ? r.value : { unread: r.gap.why === 'timed out' ? 'timeout' as const : 'failed' as const }))
      : Promise.resolve({ unread: 'engine' as const }),
  ])
  return {
    sessionId: record.claudeSessionId,
    ...(record.taskId ? { taskId: record.taskId } : {}),
    ...(task?.title ? { taskTitle: task.title } : {}),
    engine: caps.id,
    engineName: caps.displayName,
    start,
    messages,
    compaction: { ...(record.lastCompactAt ? { lastAt: record.lastCompactAt } : {}), hooked, off: hooks.engine ? hooks.off : [], ...compaction },
    ...('tokens' in first ? { firstRequest: { tokens: first.tokens } } : { firstRequestUnread: first.unread }),
  }
}
