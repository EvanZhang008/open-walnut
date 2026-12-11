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
 *    tools (walnut-mount-verdict.ts walnutMountHad, the send path's own reading), and the hints any next
 *    message would carry, planned by the send pipeline itself (hints/hint-send.ts
 *    previewNextSendHints, never committed). What only a message calls for (a Thread filing note, a
 *    hint a message asks for, the queue's changed-instructions notice) is named, never shown as
 *    present or as nothing; what each hint was last told is the record (hintState.told);
 *  - After a compaction, a preview of now, for a session whose engine runs Walnut's compaction hooks
 *    (Claude Code, not a slim or subagent session): what the hooks would put in if it compacted now
 *    (open-items.ts collectOpenItems in its preview mode, the instruction parts, own-readback.ts).
 * Its first request's input tokens, measured from the engine's transcript, stand alone: nothing is
 * subtracted from a past total; when they cannot be read, the reason is named.
 *
 * Read-only: every read here records nothing as told. Every read that can wait has a deadline.
 */
import fsp from 'node:fs/promises'
import type { SessionRecord, Task } from '../types.js'
import type { EngineCapabilities } from '../agents/engine-registry.js'
import { withDeadline } from '../../lib/with-deadline.js'
import { log } from '../../logging/index.js'
import { PROMPT_LAYERS, promptStartOf, splitByMatch, splitByRecord, type LayerSlice } from './prompt-layers.js'

/** A part beside the prompt, as Walnut would send it now. */
export interface ContextPart {
  id: string
  name: string
  /** Who writes it and when it goes out, in a few words. */
  source: string
  chars: number
  text: string
}

/** Why the first request's size is not shown: each its own words in the view. */
export type FirstRequestUnread =
  /** Its transcript is on another machine, which is not read for this. */
  | 'remote'
  /** No folder recorded, or one whose transcript path cannot be named. */
  | 'no-path'
  /** No transcript file at its path. */
  | 'missing'
  /** Its transcript is archived (`<sid>.jsonl.gz`): not restored for this read. */
  | 'archived'
  /** The file was read to its end and holds no first request yet. */
  | 'not-yet'
  /** The bounded read of its head found no request usage. */
  | 'bounded'
  /** The read ran past its deadline. */
  | 'timeout'

export interface SessionContextLayers {
  sessionId: string
  taskId?: string
  engine: string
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
  }
  /** With its messages: a preview of now, and when each hint was last told (a record). */
  messages: {
    parts: ContextPart[]
    told: Array<{ kind: string; name: string; at: string }>
    /** Added only when a message calls for it: named, never shown as present or as nothing. */
    conditional: string[]
  }
  /** After a compaction: a preview of now; `hooked` false when this engine gets no note after one. */
  compaction: { lastAt?: string; hooked: boolean; parts: ContextPart[] }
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

async function quietly<T>(what: string, p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return withDeadline(p.catch((error: unknown) => {
    log.web.debug('session context layers: part not read', { what, error: String(error) })
    return fallback
  }), ms, () => fallback)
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
    return { unread: cut ? 'bounded' : 'not-yet' }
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
  const startup = await startupPart(record, task, stored, runtimeKind)
  const extra = { ...(notRecorded ? { notRecorded } : {}), ...(startup ? { startup } : {}) }
  if (!stored) return { stored: false, promptChars: 0, split: 'whole', layers: [], ...extra }
  const when = promptStartOf(stored, record.appliedPromptLayers) ?? {}
  const recorded = splitByRecord(stored, record.appliedPromptLayers)
  if (recorded) return { stored: true, promptChars: stored.length, split: 'recorded', layers: recorded, ...when, ...extra }
  // No boundaries of its own: today's blocks for this task, found word for word.
  const composed = await quietly('compose', (async () => {
    const { composeSessionContext } = await import('./session-context.js')
    return (await composeSessionContext(record.taskId ?? '', record.host, task ? { task } : undefined)).composed
  })(), COMPOSE_MS, null)
  return { stored: true, promptChars: stored.length, split: composed ? 'matched' : 'whole', layers: splitByMatch(stored, composed?.blocks ?? []), ...when, ...extra }
}

/**
 * The own readback a session's start gets, when its spawn gives it the hook: the spawn's own decision
 * (providers/own-readback-hook.ts ownReadbackHooks, from the role its prompt states), on an engine
 * that runs Walnut's hooks (Claude Code, not a slim profile: claude-session-settings.ts).
 */
async function ownReadbackHookedHere(record: SessionRecord, stored: string, runtimeKind: string): Promise<boolean> {
  if (runtimeKind !== 'native' || record.profile?.slim || !stored) return false
  const [{ ownReadbackHooks }, { orgRoleOfPrompt }] = await Promise.all([
    import('../../providers/own-readback-hook.js'),
    import('../org/org-prompt-role.js'),
  ])
  return ownReadbackHooks(orgRoleOfPrompt(stored), stored) !== null
}

async function startupPart(record: SessionRecord, task: Task | undefined, stored: string, runtimeKind: string): Promise<ContextPart | undefined> {
  if (!task || !(await ownReadbackHookedHere(record, stored, runtimeKind))) return undefined
  const { ownReadbackText } = await import('./own-readback.js')
  const text = await quietly('own-readback-startup', ownReadbackText(task, 'startup'), READ_MS, '')
  return text ? part('own-startup', 'Its own MEMORY.md, skills and recent work',
    'The startup hook reads these back when a new conversation starts, not when a restart resumes it. Walnut keeps no copy of what its last start got: this is what a start now would get', text) : undefined
}

/** With its messages, now: the tool instructions, and the hints any next message would carry (never committed). */
async function messageParts(record: SessionRecord): Promise<SessionContextLayers['messages']> {
  const parts: ContextPart[] = []
  const { walnutMountHad } = await import('./walnut-mount-verdict.js')
  if (walnutMountHad(record)) {
    const { walnutMcpInstructions } = await import('../../mcp/instructions.js')
    const def = PROMPT_LAYERS.find((l) => l.id === 'mcp')!
    parts.push(part('mcp', def.name, 'Walnut\'s tool server; the engine puts them in the system prompt of every request', walnutMcpInstructions()))
  }
  const { previewNextSendHints } = await import('../hints/hint-send.js')
  // A message with no words of its own: what the pipeline adds to any message now, never sent.
  const hints = await quietly('next-send', previewNextSendHints(record.claudeSessionId, record), READ_MS, [])
  const { effectiveHints } = await import('../hints/hint-registry.js')
  const config = await import('../config-manager.js').then((m) => m.getConfig()).catch(() => null)
  const all = effectiveHints(config)
  const labels = new Map(all.map((h) => [h.kind, h.label]))
  const name = (kind: string) => labels.get(kind) ?? kind
  for (const h of hints) parts.push(part(`hint-${h.kind}`, name(h.kind), 'A message hint, added to the message it rides', h.text))
  const carried = new Set(hints.map((h) => h.kind))
  const told = Object.entries(record.hintState?.told ?? {})
    .filter(([kind, t]) => !carried.has(kind) && !!t.at && Date.parse(t.at) > 0)
    .map(([kind, t]) => ({ kind, name: name(kind), at: t.at }))
    .sort((a, b) => b.at.localeCompare(a.at))
  // What a message's own words or the queue decide: the preview plans none of them.
  const waiting = all.filter((h) => h.enabled && !carried.has(h.kind))
  const asked = waiting.filter((h) => h.triggers.includes('on_request')).map((h) => h.label)
  const conditional = [
    ...(asked.length ? [`${asked.join(', ')} (when a message asks for ${asked.length === 1 ? 'it' : 'them'})`] : []),
    ...waiting.filter((h) => h.kind === 'threads').map((h) => `${h.label} (when your words are filed as one of its Threads)`),
    'Changed default instructions (when they changed since its start)',
  ]
  return { parts, told, conditional }
}

/** The engine runs Walnut's compaction hooks for this session (claude-session-settings.ts, session-settings-hooks.ts). */
async function compactionHooked(record: SessionRecord, runtimeKind: string): Promise<boolean> {
  if (runtimeKind !== 'native' || record.profile?.slim) return false
  const { isSubagentLane } = await import('../subagents/types.js')
  return !isSubagentLane(record.lane)
}

/** After a compaction, now: the main hook's text, the instruction parts' hooks, and the own readback. */
async function compactionParts(record: SessionRecord, task: Task | undefined, runtimeKind: string): Promise<ContextPart[]> {
  if (!task) return []
  const { collectOpenItems } = await import('./open-items.js')
  const { INSTRUCTION_HOOK_PARTS } = await import('./instruction-hook-parts.js')
  const sid = record.claudeSessionId
  const now = Date.now()
  // The hooks every Claude Code session gets (compact-open-items-hook.ts): the main one, then one per part.
  const [main, ...pieces] = await Promise.all([
    quietly('hook', collectOpenItems(sid, now, { afterCompaction: true, parts: INSTRUCTION_HOOK_PARTS, preview: true }), HOOK_MS, null),
    ...Array.from({ length: INSTRUCTION_HOOK_PARTS }, (_, i) =>
      quietly('hook-part', collectOpenItems(sid, now, { afterCompaction: true, part: i + 1, of: INSTRUCTION_HOOK_PARTS, preview: true }), HOOK_MS, null)),
  ])
  const out: ContextPart[] = []
  if (main?.text) out.push(part('hook', 'Walnut\'s note after a compaction', 'Its open work, its place, your recent words, the message hints and more, read again', main.text))
  const changed = pieces.map((p) => p?.text ?? '').filter(Boolean).join('\n\n')
  if (changed) out.push(part('instructions', 'Changed default instructions', 'What Walnut\'s default instructions say now that its start prompt does not', changed))
  if (await ownReadbackHookedHere(record, record.appliedAppendSystemPrompt ?? '', runtimeKind)) {
    const { ownReadbackText } = await import('./own-readback.js')
    const own = await quietly('own-readback', ownReadbackText(task, 'compact', now), READ_MS, '')
    if (own) out.push(part('own-readback', 'Its own MEMORY.md, skills and recent work', 'What it keeps for itself, read back', own))
  }
  return out
}

export async function readSessionContextLayers(record: SessionRecord): Promise<SessionContextLayers> {
  const { engineCaps } = await import('../agents/engine-registry.js')
  const caps = engineCaps(record.engine)
  const task: Task | undefined = record.taskId
    ? await quietly('task', import('../task-manager.js').then((m) => m.getTask(record.taskId!)), READ_MS, undefined)
    : undefined
  const hooked = await compactionHooked(record, caps.runtimeKind)
  const [start, messages, parts, first] = await Promise.all([
    startLayers(record, task, caps),
    messageParts(record),
    hooked ? compactionParts(record, task, caps.runtimeKind) : Promise.resolve([]),
    quietly('first-request', firstRequestTokens(record), READ_MS, { unread: 'timeout' as const }),
  ])
  return {
    sessionId: record.claudeSessionId,
    ...(record.taskId ? { taskId: record.taskId } : {}),
    engine: caps.id,
    start,
    messages,
    compaction: { ...(record.lastCompactAt ? { lastAt: record.lastCompactAt } : {}), hooked, parts },
    ...('tokens' in first ? { firstRequest: { tokens: first.tokens } } : { firstRequestUnread: first.unread }),
  }
}
