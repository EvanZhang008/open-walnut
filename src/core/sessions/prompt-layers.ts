/**
 * The layers a person reads a session's start prompt by (2026-12-11, the user, of the context each
 * layer puts into a session: "能不能ui上面也能显示要不我都不知道是啥", can the UI show it too,
 * otherwise I do not know what it is). A layer is a group of the registered prompt blocks
 * (prompt-blocks.ts PROMPT_BLOCKS), named as the user names them, with who writes it.
 *
 * This file is the ONE place that names them: the session's context route
 * (web/routes/context-session-layers.ts) and the web read these names, and
 * tests/core/sessions/prompt-layers.test.ts holds that every registered block is in exactly one layer.
 *
 * How a stored prompt is split (splitIntoLayers): never by reading its headings (a second parser of
 * Walnut's own words). The builder composes today's blocks for the session's task
 * (session-context.ts composeSessionContext), and each block's text is found in the stored prompt, in
 * order. Text between two found blocks is the older wording of the blocks that were not found there
 * (a block that changed since the session started), so it is that block's layer, marked changed. Text
 * no block accounts for (a caller's own prompt, the persona of an ask) is its own row.
 */
import { PROMPT_BLOCKS } from './prompt-blocks.js'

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
  { id: 'user', name: 'USER.md', source: 'You, on the Memory page',
    blocks: ['user-profile', 'standing-user'] },
  { id: 'memory', name: 'Memory', source: 'Walnut\'s global MEMORY.md, on the Memory page',
    blocks: ['standing-memory', 'agent-context'] },
  { id: 'skills', name: 'Walnut skills index', source: 'Walnut: one line per skill',
    blocks: ['skills-index'] },
  { id: 'mcp', name: 'Walnut tool instructions', source: 'Walnut\'s tool server: the engine adds them to the prompt',
    blocks: ['mcp-instructions'] },
] as const

/** Text no registered block accounts for: a caller's own prompt, an ask's persona, an older format. */
export const OTHER_LAYER: Omit<PromptLayerDef, 'blocks'> = {
  id: 'other', name: 'Other text it started with', source: 'Not one of today\'s blocks: the caller that started it, or an older wording',
}

const LAYER_OF = new Map<string, PromptLayerDef>()
for (const l of PROMPT_LAYERS) for (const b of l.blocks) LAYER_OF.set(b, l)

/** The layer a registered block belongs to (a block outside every layer is a bug the test catches). */
export function layerOfBlock(id: string): PromptLayerDef | undefined {
  return LAYER_OF.get(id)
}

/** Every registered block id: what the test compares the layers with. */
export const REGISTERED_BLOCK_IDS: readonly string[] = PROMPT_BLOCKS.map((b) => b.id)

export interface LayerSlice {
  id: string
  name: string
  source: string
  /** Characters (String.length), as the prompt caps count. */
  chars: number
  /** The layer's words in the stored prompt, its parts in prompt order. */
  text: string
  /** Its blocks, in prompt order. */
  blocks: string[]
  /** Part of it reads otherwise today: the session holds an older wording. */
  changed?: true
}

/**
 * The stored prompt as layers, by today's composed blocks (see the header). Every character of
 * `stored` lands in exactly one layer; blank text between parts joins the part before it.
 */
export function splitIntoLayers(stored: string, blocks: ReadonlyArray<{ id: string; text: string }>): LayerSlice[] {
  type Seg = { start: number; end: number; block?: string; changed?: boolean }
  const segs: Seg[] = []
  let cursor = 0
  let missing: string[] = []
  const gap = (end: number) => {
    if (end <= cursor) return
    const blank = !stored.slice(cursor, end).trim()
    const last = segs[segs.length - 1]
    if (blank && last) last.end = end
    else segs.push({ start: cursor, end, ...(missing.length ? { block: missing[0], changed: true } : {}) })
    cursor = end
  }
  for (const b of blocks) {
    if (!b.text) continue
    const at = stored.indexOf(b.text, cursor)
    if (at < 0) { missing.push(b.id); continue }
    gap(at)
    missing = []
    segs.push({ start: at, end: at + b.text.length, block: b.id })
    cursor = at + b.text.length
  }
  gap(stored.length)

  const out = new Map<string, LayerSlice>()
  for (const s of segs) {
    const def = (s.block ? layerOfBlock(s.block) : undefined) ?? OTHER_LAYER
    const slice = out.get(def.id) ?? { id: def.id, name: def.name, source: def.source, chars: 0, text: '', blocks: [] }
    const text = stored.slice(s.start, s.end)
    slice.text += text
    slice.chars += text.length
    if (s.block && !slice.blocks.includes(s.block)) slice.blocks.push(s.block)
    if (s.changed) slice.changed = true
    out.set(def.id, slice)
  }
  return [...out.values()]
}
