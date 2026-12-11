/**
 * What a task session reads, part by part, for the session's "What it reads" view
 * (web/routes/context-session-layers.ts, experiment `session_context_layers`).
 *
 * Four kinds of part, each said as what it is:
 *  - its start prompt (the stored `--append-system-prompt`, SessionRecord.appliedAppendSystemPrompt),
 *    split into layers by today's builder (prompt-layers.ts splitIntoLayers): the words it holds;
 *  - Walnut's tool instructions, which the engine adds to the system prompt (src/mcp/instructions.ts);
 *  - the parts sent with its first message and after each compaction (the ORG rules and team
 *    guidance hints, its own MEMORY.md read back), as they read now, with when it was last told each;
 *  - what a compaction sends again, measured now, and when the last one was;
 *  - its first request's input tokens, from the engine's transcript, when the session runs here.
 *
 * Read-only: nothing here notes anything as told (instructionNoticeFor with ignoreTold, the
 * hints' text functions, the read-back's text). Every read that can wait has a deadline.
 */
import fsp from 'node:fs/promises'
import type { SessionRecord, Task } from '../types.js'
import { withDeadline } from '../../lib/with-deadline.js'
import { log } from '../../logging/index.js'
import { PROMPT_LAYERS, splitIntoLayers, type LayerSlice } from './prompt-layers.js'

/** A part sent beside the prompt (a hint or a hook), as it reads now. */
export interface SentPart {
  id: string
  name: string
  source: string
  /** When it goes out, in a few words. */
  when: string
  chars: number
  text: string
  /** When this session was last told it (ISO), if known. */
  toldAt?: string
}

export interface SessionContextLayers {
  sessionId: string
  taskId?: string
  engine: string
  /** The stored start prompt is there to split (a session started before Walnut stored it has none). */
  stored: boolean
  promptChars: number
  layers: LayerSlice[]
  /** Today's builder could not run in time: the layers are one row of the whole text. */
  unsplit?: true
  sent: SentPart[]
  compaction: {
    /** When Walnut last read a compaction boundary in this session. */
    lastAt?: string
    /** What a compaction sends again now, measured now. */
    parts: Array<{ id: string; name: string; chars: number }>
  }
  /** The first request's input tokens (input, cache write and cache read), when known. */
  firstRequest?: { tokens: number; walnutTokens: number }
  /** Why the first request is not known, in a few words. */
  firstRequestWhy?: string
}

const COMPOSE_MS = 4_000
const READ_MS = 3_000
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

export async function readSessionContextLayers(record: SessionRecord): Promise<SessionContextLayers> {
  const { engineCaps } = await import('../agents/engine-registry.js')
  const caps = engineCaps(record.engine)
  const stored = record.appliedAppendSystemPrompt ?? ''
  const task: Task | undefined = record.taskId
    ? await quietly('task', import('../task-manager.js').then((m) => m.getTask(record.taskId!)), READ_MS, undefined)
    : undefined

  // The layers: today's blocks for this task, found in the stored prompt.
  let layers: LayerSlice[] = []
  let unsplit: true | undefined
  if (stored) {
    const composed = await quietly('compose', (async () => {
      const { composeSessionContext } = await import('./session-context.js')
      return (await composeSessionContext(record.taskId ?? '', record.host, task ? { task } : undefined)).composed
    })(), COMPOSE_MS, null)
    if (composed) layers = splitIntoLayers(stored, composed.blocks)
    else {
      unsplit = true
      layers = splitIntoLayers(stored, [])
    }
  }

  const sent: SentPart[] = []
  const told = record.hintState?.told ?? {}
  // Walnut's tool instructions: in the system prompt of a session that has Walnut's tools.
  if (record.mcpMountStatus?.walnut || record.profile?.mcpServers?.walnut) {
    const { walnutMcpInstructions } = await import('../../mcp/instructions.js')
    const text = walnutMcpInstructions()
    const def = PROMPT_LAYERS.find((l) => l.id === 'mcp')!
    sent.push({ id: 'mcp', name: def.name, source: def.source, when: 'In the system prompt of every request', chars: text.length, text })
  }

  let orgRules = ''
  let guidance = ''
  let ownMemory = ''
  if (task) {
    const [rulesState, guidanceState] = await Promise.all([
      quietly('org-rules', import('../org/org-rules-hint.js').then((m) => m.orgRulesFor(task)), READ_MS, null),
      quietly('team-guidance', import('../org/reflection/team-guidance-hint.js').then((m) => m.teamGuidanceFor(task)), READ_MS, null),
    ])
    if (rulesState?.layers.length) {
      orgRules = (await import('../org/org-rules-hint.js')).orgRulesText(rulesState) ?? ''
    }
    if (guidanceState) guidance = (await import('../org/reflection/team-guidance-hint.js')).teamGuidanceText(guidanceState)
    const { ownReadbackHooked, ownReadbackText } = await import('./own-readback.js')
    ownMemory = ownReadbackHooked(record)
      ? await quietly('own-readback', ownReadbackText(task, 'startup'), READ_MS, '')
      : await quietly('own-memory', (async () => {
        const [{ agentMemoryAfterCompaction }, { readNodeMemory }] = await Promise.all([import('./agent-memory.js'), import('../artifacts/node-memory.js')])
        return agentMemoryAfterCompaction(task, await readNodeMemory(task.id).catch(() => undefined))
      })(), READ_MS, '')
  }
  const at = (kind: string) => told[kind]?.at
  if (orgRules) sent.push({ id: 'org-rules', name: 'ORG rules and memory', source: 'The CEO, its VP and its Directors, on the Org page', when: 'With its first message, after each compaction, and when they change', chars: orgRules.length, text: orgRules, ...(at('org-rules') ? { toldAt: at('org-rules') } : {}) })
  if (guidance) sent.push({ id: 'team-guidance', name: 'Team guidance', source: 'Its manager\'s reflection, and the org\'s skills', when: 'With its first message, after each compaction, and when it changes', chars: guidance.length, text: guidance, ...(at('team-guidance') ? { toldAt: at('team-guidance') } : {}) })
  if (ownMemory) sent.push({ id: 'own-memory', name: 'Its own MEMORY.md', source: 'The session itself writes it (agent_memory_write)', when: 'When a new conversation starts and after each compaction', chars: ownMemory.length, text: ownMemory })

  // What a compaction sends again, measured now (open-items.ts collectOpenItems, its hook branch).
  const parts: SessionContextLayers['compaction']['parts'] = []
  if (task && stored) {
    const changed = await quietly('instructions', (async () => {
      await (await import('./prompt-inputs.js')).refreshPromptInputs()
      return (await import('./instruction-notice.js')).instructionNoticeFor(record, task, { ignoreTold: true }) ?? ''
    })(), READ_MS, '')
    if (changed) parts.push({ id: 'instructions', name: 'Changed default instructions', chars: changed.length })
    if ((task.org_role === 'main' || task.org_role === 'lead') && task.phase !== 'COMPLETE') {
      const core = (await import('./session-context.js')).coreInstructionsBlock(task)
      if (core) parts.push({ id: 'core', name: 'Core instructions', chars: core.length })
    }
  }
  for (const p of sent) if (p.id !== 'mcp') parts.push({ id: p.id, name: p.name, chars: p.chars })

  const result: SessionContextLayers = {
    sessionId: record.claudeSessionId,
    ...(record.taskId ? { taskId: record.taskId } : {}),
    engine: caps.id,
    stored: !!stored,
    promptChars: stored.length,
    layers,
    ...(unsplit ? { unsplit } : {}),
    sent,
    compaction: { ...(record.lastCompactAt ? { lastAt: record.lastCompactAt } : {}), parts },
  }

  const first = await quietly('first-request', firstRequestTokens(record), READ_MS, null)
  if (first) {
    const { estimateTokens } = await import('../daily-log.js')
    // Walnut's words in that request: the prompt and every part sent beside it (as they read now).
    const walnut = estimateTokens(stored) + sent.reduce((n, p) => n + estimateTokens(p.text), 0)
    result.firstRequest = { tokens: first, walnutTokens: walnut }
  } else {
    result.firstRequestWhy = record.host && record.host !== '__local__'
      ? 'It runs on another machine, whose transcript is not read for this.'
      : 'Its first request is not in its transcript yet.'
  }
  return result
}
