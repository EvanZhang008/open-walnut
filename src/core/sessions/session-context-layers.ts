/**
 * What a task session reads, part by part, for the session's "What it reads" view
 * (GET /api/context/layers, experiment `session_context_layers`).
 *
 * The rule over every part (2026-12-11, the design review): the view shows what the session really
 * got, and says plainly when a part is a preview of now rather than a record. Three groups, named by
 * when their contents reach the session:
 *  - At its start: its stored start prompt (SessionRecord.appliedAppendSystemPrompt), a record, split
 *    by the layer boundaries its spawn recorded (prompt-layers.ts splitByRecord), else by the blocks
 *    found word for word (splitByMatch);
 *  - With its messages, a preview of now: Walnut's tool instructions (the engine puts them in the
 *    system prompt of every request), and the hints its next message would carry, planned by the
 *    send pipeline itself (hints/hint-send.ts prepareHintedSend, never committed); what each hint
 *    was last told is the record (hintState.told);
 *  - After a compaction, a preview of now: what the compaction hooks would put in if it compacted
 *    now (open-items.ts collectOpenItems in its preview mode, the instruction parts, own-readback.ts).
 * Its first request's input tokens, measured from the engine's transcript, stand alone: nothing is
 * subtracted from a past total.
 *
 * Read-only: every read here records nothing as told. Every read that can wait has a deadline.
 */
import fsp from 'node:fs/promises'
import type { SessionRecord, Task } from '../types.js'
import { withDeadline } from '../../lib/with-deadline.js'
import { log } from '../../logging/index.js'
import { PROMPT_LAYERS, splitByMatch, splitByRecord, type LayerSlice } from './prompt-layers.js'

/** A part beside the prompt, as Walnut would send it now. */
export interface ContextPart {
  id: string
  name: string
  /** Who writes it and when it goes out, in a few words. */
  source: string
  chars: number
  text: string
}

export interface SessionContextLayers {
  sessionId: string
  taskId?: string
  engine: string
  /** At its start: a record. */
  start: {
    /** The stored start prompt is there to split (a session started before Walnut stored it has none). */
    stored: boolean
    promptChars: number
    /** recorded: by the spawn's own boundaries; matched: only blocks found word for word are named; whole: one row. */
    split: 'recorded' | 'matched' | 'whole'
    layers: LayerSlice[]
  }
  /** With its messages: a preview of now, and when each hint was last told (a record). */
  messages: {
    parts: ContextPart[]
    told: Array<{ kind: string; name: string; at: string }>
  }
  /** After a compaction: a preview of now. */
  compaction: { lastAt?: string; parts: ContextPart[] }
  /** The first request's input tokens (input, cache write and cache read), when known: measured. */
  firstRequest?: { tokens: number }
  /** Why the first request is not known, in a few words. */
  firstRequestWhy?: string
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

/** The engine's transcript head on this machine: its first main-loop request's usage. */
export async function firstRequestTokens(record: Pick<SessionRecord, 'claudeSessionId' | 'cwd' | 'host'>): Promise<number | null> {
  if (record.host && record.host !== '__local__') return null
  if (!record.cwd) return null
  const { canonicalJsonlPath, isSafeForProjectEncoding } = await import('../session-file-reader.js')
  if (!isSafeForProjectEncoding(record.cwd)) return null
  const fh = await fsp.open(canonicalJsonlPath(record.claudeSessionId, record.cwd), 'r').catch(() => null)
  if (!fh) return null
  try {
    const buf = Buffer.alloc(HEAD_BYTES)
    const { bytesRead } = await fh.read(buf, 0, HEAD_BYTES, 0)
    const lines = buf.subarray(0, bytesRead).toString('utf8').split('\n')
    // The last line may be cut by the read: only whole lines are read.
    if (bytesRead === HEAD_BYTES) lines.pop()
    for (const line of lines) {
      if (!line.includes('"usage"')) continue
      let row: { type?: string; isSidechain?: boolean; message?: { usage?: Record<string, unknown> } }
      try { row = JSON.parse(line) } catch { continue }
      if (row.type !== 'assistant' || row.isSidechain || !row.message?.usage) continue
      const u = row.message.usage
      const n = (k: string) => (typeof u[k] === 'number' ? (u[k] as number) : 0)
      const total = n('input_tokens') + n('cache_creation_input_tokens') + n('cache_read_input_tokens')
      return total > 0 ? total : null
    }
    return null
  } finally {
    await fh.close().catch(() => undefined)
  }
}

const part = (id: string, name: string, source: string, text: string): ContextPart => ({ id, name, source, chars: text.length, text })

async function startLayers(record: SessionRecord, task: Task | undefined): Promise<SessionContextLayers['start']> {
  const stored = record.appliedAppendSystemPrompt ?? ''
  if (!stored) return { stored: false, promptChars: 0, split: 'whole', layers: [] }
  const recorded = splitByRecord(stored, record.appliedPromptLayers)
  if (recorded) return { stored: true, promptChars: stored.length, split: 'recorded', layers: recorded }
  // No record of its own: today's blocks for this task, found word for word.
  const composed = await quietly('compose', (async () => {
    const { composeSessionContext } = await import('./session-context.js')
    return (await composeSessionContext(record.taskId ?? '', record.host, task ? { task } : undefined)).composed
  })(), COMPOSE_MS, null)
  return { stored: true, promptChars: stored.length, split: composed ? 'matched' : 'whole', layers: splitByMatch(stored, composed?.blocks ?? []) }
}

/** With its messages, now: the tool instructions, and the hints its next message would carry (never committed). */
async function messageParts(record: SessionRecord): Promise<SessionContextLayers['messages']> {
  const parts: ContextPart[] = []
  if (record.mcpMountStatus?.walnut || record.profile?.mcpServers?.walnut) {
    const { walnutMcpInstructions } = await import('../../mcp/instructions.js')
    const def = PROMPT_LAYERS.find((l) => l.id === 'mcp')!
    parts.push(part('mcp', def.name, 'Walnut\'s tool server; the engine puts them in the system prompt of every request', walnutMcpInstructions()))
  }
  const { prepareHintedSend } = await import('../hints/hint-send.js')
  // A message you type into its chat now, with no words: what the pipeline would add to it. Never
  // filed as one of your requests (threads: false), and its commit is never called.
  const planned = await quietly('next-send', prepareHintedSend(record.claudeSessionId, record, '', { sentBy: 'person', inChat: true, threads: false }), READ_MS, null)
  const { effectiveHints } = await import('../hints/hint-registry.js')
  const config = await import('../config-manager.js').then((m) => m.getConfig()).catch(() => null)
  const labels = new Map(effectiveHints(config).map((h) => [h.kind, h.label]))
  const name = (kind: string) => labels.get(kind) ?? kind
  for (const h of planned?.hints ?? []) parts.push(part(`hint-${h.kind}`, name(h.kind), 'A message hint, added to the message it rides', h.text))
  const carried = new Set((planned?.hints ?? []).map((h) => h.kind))
  const told = Object.entries(record.hintState?.told ?? {})
    .filter(([kind, t]) => !carried.has(kind) && !!t.at && Date.parse(t.at) > 0)
    .map(([kind, t]) => ({ kind, name: name(kind), at: t.at }))
    .sort((a, b) => b.at.localeCompare(a.at))
  return { parts, told }
}

/** After a compaction, now: the main hook's text, the instruction parts' hooks, and the own readback. */
async function compactionParts(record: SessionRecord, task: Task | undefined): Promise<ContextPart[]> {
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
  const { ownReadbackHooked, ownReadbackText } = await import('./own-readback.js')
  if (ownReadbackHooked(record)) {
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
  const [start, messages, parts, first] = await Promise.all([
    startLayers(record, task),
    messageParts(record),
    compactionParts(record, task),
    quietly('first-request', firstRequestTokens(record), READ_MS, null),
  ])
  return {
    sessionId: record.claudeSessionId,
    ...(record.taskId ? { taskId: record.taskId } : {}),
    engine: caps.id,
    start,
    messages,
    compaction: { ...(record.lastCompactAt ? { lastAt: record.lastCompactAt } : {}), parts },
    ...(first ? { firstRequest: { tokens: first } } : {
      firstRequestWhy: record.host && record.host !== '__local__'
        ? 'It runs on another machine, whose transcript is not read for this.'
        : 'Its first request is not in its transcript yet.',
    }),
  }
}
