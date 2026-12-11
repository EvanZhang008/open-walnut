/**
 * The layers a person reads a session's start prompt by (2026-12-11, the user, of the context each
 * layer puts into a session: "能不能ui上面也能显示要不我都不知道是啥", can the UI show it too,
 * otherwise I do not know what it is). A layer is a group of the registered prompt blocks
 * (prompt-blocks.ts PROMPT_BLOCKS), named as the user names them, with who writes it.
 *
 * This file is the ONE place that names them: the session's context route
 * (core/sessions/session-context-layers.ts) and the web read these names, and
 * tests/core/sessions/prompt-layers.test.ts holds that every registered block is in exactly one layer.
 *
 * How a stored prompt is split, never by reading its headings (a second parser of Walnut's own words):
 *  - Recorded (splitByRecord): the spawn records where each layer begins and ends as it builds the
 *    prompt (promptLayerSpans, joinedLayerSpans; SessionRecord.appliedPromptLayers), with the hash of
 *    the prompt they index. The split is exact.
 *  - Matched (splitByMatch), for a prompt with no record of its own (spawned before Walnut kept one,
 *    or replaced since by a writer that keeps none): today's blocks for its task are found in it word
 *    for word, in order, and only those are named. Every run between them is its own row, "Not
 *    matched", never given to a neighbour: an older wording cannot be told from another block's.
 */
import type { SessionPromptLayers } from '../types.js'
import { textHash } from './instruction-text-cache.js'
import { PROMPT_BLOCKS, TASK_CONTEXT_SEPARATOR } from './prompt-blocks.js'

export interface PromptLayerDef {
  id: string
  /** As the user reads it. */
  name: string
  /** Who writes it and where it is changed, in a few words. */
  source: string
  blocks: readonly string[]
}

export const PROMPT_LAYERS: readonly PromptLayerDef[] = [
  { id: 'opening', name: 'Opening and settings', source: 'Walnut: its rules for this kind of session, and your Settings (reply language, approvals)',
    blocks: ['identity', 'task-state', 'own-notes', 'org-role', 'task-routing', 'tools', 'work-rules', 'demo', 'persona', 'agent-persona'] },
  { id: 'core', name: 'Core instructions', source: 'You, on the Org page (else Walnut\'s default for the role)',
    blocks: ['core-instructions'] },
  { id: 'place', name: 'Where work lives', source: 'Walnut: the task directory, the rule, and your machines',
    blocks: ['task-dir', 'where-work-lives', 'fleet'] },
  { id: 'charter', name: 'How we work', source: 'Walnut: the team charter (a worker reads it without the leader bullets)',
    blocks: ['how-we-work', 'pure-leader'] },
  { id: 'user', name: 'USER.md', source: 'Your own standing instructions file, which you edit on the Memory page',
    blocks: ['user-profile', 'standing-user'] },
  { id: 'memory', name: 'MEMORY.md', source: 'Walnut\'s global MEMORY.md, on the Memory page',
    blocks: ['standing-memory', 'agent-context'] },
  { id: 'skills', name: 'Walnut skills index', source: 'Walnut: one line per skill',
    blocks: ['skills-index'] },
  { id: 'mcp', name: 'Walnut tool instructions', source: 'Walnut\'s tool server: the engine adds them to the prompt',
    blocks: ['mcp-instructions'] },
] as const

/** A caller's own prompt ahead of Walnut's (prompt-blocks.ts joinCallerAndContext), with the separator. */
export const CALLER_LAYER: Omit<PromptLayerDef, 'blocks'> = {
  id: 'caller', name: 'Its caller\'s own prompt', source: 'The plugin, routine or tool that started it, ahead of Walnut\'s parts',
}

/** A run of the stored prompt that matches none of today's blocks word for word. */
export const UNMATCHED_LAYER: Omit<PromptLayerDef, 'blocks'> = {
  id: 'unmatched', name: 'Not matched (older wording)',
  source: 'Older wording: these words are in the prompt it started with, but read like none of today\'s parts, so Walnut does not say which part they were',
}

const LAYER_OF = new Map<string, PromptLayerDef>()
for (const l of PROMPT_LAYERS) for (const b of l.blocks) LAYER_OF.set(b, l)
const LAYER_BY_ID = new Map<string, Omit<PromptLayerDef, 'blocks'>>([...PROMPT_LAYERS.map((l) => [l.id, l] as const), [CALLER_LAYER.id, CALLER_LAYER]])

/** The layer a registered block belongs to (a block outside every layer is a bug the test catches). */
export function layerOfBlock(id: string): PromptLayerDef | undefined {
  return LAYER_OF.get(id)
}

/** Every registered block id: what the test compares the layers with. */
export const REGISTERED_BLOCK_IDS: readonly string[] = PROMPT_BLOCKS.map((b) => b.id)

export type LayerSpan = SessionPromptLayers['spans'][number]

/**
 * Where each layer of a composed prompt begins and ends (composer blocks, joined with nothing
 * between them: PromptComposer.text). Neighbouring blocks of one layer are one span.
 */
export function promptLayerSpans(blocks: ReadonlyArray<{ id: string; text: string }>): LayerSpan[] {
  const spans: LayerSpan[] = []
  let at = 0
  for (const b of blocks) {
    if (!b.text) continue
    const layer = layerOfBlock(b.id)?.id ?? UNMATCHED_LAYER.id
    const last = spans[spans.length - 1]
    if (last && last.layer === layer && last.end === at) last.end = at + b.text.length
    else spans.push({ layer, start: at, end: at + b.text.length })
    at += b.text.length
  }
  return spans
}

/** The spans of joinCallerAndContext(callerPrompt, context): the caller's words and the separator, then Walnut's shifted. */
export function joinedLayerSpans(callerPrompt: string | undefined, contextSpans: readonly LayerSpan[] | undefined, contextLength: number): LayerSpan[] | undefined {
  if (!contextLength) return callerPrompt ? [{ layer: CALLER_LAYER.id, start: 0, end: callerPrompt.length }] : undefined
  if (!contextSpans) return undefined
  if (!callerPrompt) return contextSpans.map((s) => ({ ...s }))
  const shift = callerPrompt.length + TASK_CONTEXT_SEPARATOR.length
  return [{ layer: CALLER_LAYER.id, start: 0, end: shift }, ...contextSpans.map((s) => ({ layer: s.layer, start: s.start + shift, end: s.end + shift }))]
}

/**
 * The record a start stores beside the prompt (SessionRecord.appliedPromptLayers): its layer spans
 * when the writer has them (a first launch builds the prompt here), none for a restart that rebuilt
 * it through prompt-refresh.ts, and which start it was and when, so the view names its point in time.
 */
export function promptLayersRecord(prompt: string, spans: readonly LayerSpan[] | undefined, by: 'launch' | 'restart' = 'launch', now = Date.now()): SessionPromptLayers | undefined {
  if (!prompt) return undefined
  return { promptHash: textHash(prompt), spans: (spans ?? []).map((s) => ({ layer: s.layer, start: s.start, end: s.end })), by, at: new Date(now).toISOString() }
}

/** Which start stored this prompt and when, from the record beside it; null when the record is another prompt's. */
export function promptStartOf(stored: string, record: SessionPromptLayers | undefined | null): { by?: 'launch' | 'restart'; at?: string } | null {
  if (!stored || !record || record.promptHash !== textHash(stored)) return null
  return { ...(record.by ? { by: record.by } : {}), ...(record.at ? { at: record.at } : {}) }
}

export interface LayerSlice {
  /** The layer's id; an unmatched run's is `unmatched-<n>`, one row each. */
  id: string
  name: string
  source: string
  /** Characters (String.length), as the prompt caps count. */
  chars: number
  /** The layer's words in the stored prompt, its parts in prompt order. */
  text: string
}

function gather(stored: string, segs: ReadonlyArray<{ start: number; end: number; layer: string }>): LayerSlice[] {
  const out = new Map<string, LayerSlice>()
  let unmatched = 0
  for (const s of segs) {
    const text = stored.slice(s.start, s.end)
    if (!text) continue
    if (s.layer === UNMATCHED_LAYER.id) {
      unmatched += 1
      out.set(`${UNMATCHED_LAYER.id}-${unmatched}`, { id: `${UNMATCHED_LAYER.id}-${unmatched}`, name: UNMATCHED_LAYER.name, source: UNMATCHED_LAYER.source, chars: text.length, text })
      continue
    }
    const def = LAYER_BY_ID.get(s.layer) ?? UNMATCHED_LAYER
    const slice = out.get(def.id) ?? { id: def.id, name: def.name, source: def.source, chars: 0, text: '' }
    slice.text += text
    slice.chars += text.length
    out.set(def.id, slice)
  }
  return [...out.values()]
}

/**
 * The stored prompt by the spans its spawn recorded; null when the record is not this prompt's (a
 * refresh or a fork replaced the prompt without one) or does not cover it end to end.
 */
export function splitByRecord(stored: string, record: SessionPromptLayers | undefined | null): LayerSlice[] | null {
  if (!record?.spans?.length || record.promptHash !== textHash(stored)) return null
  let at = 0
  for (const s of record.spans) {
    if (s.start !== at || s.end <= s.start) return null
    at = s.end
  }
  if (at !== stored.length) return null
  // A layer id this build does not know (a later build named it) is not guessed at.
  return gather(stored, record.spans.map((s) => ({ ...s, layer: LAYER_BY_ID.has(s.layer) ? s.layer : UNMATCHED_LAYER.id })))
}

/**
 * The stored prompt by today's composed blocks (see the header): every block found word for word is
 * named; every run between found blocks is its own "Not matched" row. Every character of `stored`
 * lands in exactly one row; a run of blank text joins the row before it.
 */
export function splitByMatch(stored: string, blocks: ReadonlyArray<{ id: string; text: string }>): LayerSlice[] {
  const segs: Array<{ start: number; end: number; layer: string }> = []
  // A caller's own prompt ahead of Walnut's: the one separator the spawn joins them with.
  const join = stored.indexOf(TASK_CONTEXT_SEPARATOR)
  let cursor = 0
  if (join >= 0) {
    cursor = join + TASK_CONTEXT_SEPARATOR.length
    segs.push({ start: 0, end: cursor, layer: CALLER_LAYER.id })
  }
  const gap = (end: number) => {
    if (end <= cursor) return
    const last = segs[segs.length - 1]
    if (!stored.slice(cursor, end).trim() && last) last.end = end
    else segs.push({ start: cursor, end, layer: UNMATCHED_LAYER.id })
    cursor = end
  }
  for (const b of blocks) {
    if (!b.text) continue
    const at = stored.indexOf(b.text, cursor)
    if (at < 0) continue
    gap(at)
    segs.push({ start: at, end: at + b.text.length, layer: layerOfBlock(b.id)?.id ?? UNMATCHED_LAYER.id })
    cursor = at + b.text.length
  }
  gap(stored.length)
  return gather(stored, segs)
}
