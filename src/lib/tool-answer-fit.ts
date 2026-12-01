/**
 * Every Walnut MCP tool answer fits what an agent's tool result takes.
 *
 * 2026-11-10: `board_get` on a big team board answered 165,884 characters, over
 * Claude Code's MCP output limit (25,000 tokens by default), so the agent got
 * nothing it could read. Any op can grow that way as the user's data grows, so
 * the servers cap every answer here, whatever the op: an answer over the cap is
 * written whole to a file, and the tool answers the op's own outcome and next,
 * the file's path and a short head instead. Dependency-light (node builtins only): the
 * daemon builds carry it (src/providers/walnut-mcp-stdio.ts) as well as the hub
 * (src/mcp/tools.ts).
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** The most characters one tool answer carries (well under 25,000 tokens of JSON). */
export const TOOL_ANSWER_MAX_CHARS = 60_000

/** How much of a too-big answer is shown inline. */
const HEAD_CHARS = 6_000

/** Spilled answers older than this are removed at the next spill. */
const KEEP_MS = 24 * 60 * 60 * 1000

export interface FitOptions {
  /** The op that answered (named in the note). */
  op: string
  /** Where a too-big answer is written; defaults to `<tmp>/walnut-tool-answers-<uid>`. */
  dir?: string
  /** Pretty-print an answer that fits (the hub's own server keeps its old shape). */
  pretty?: boolean
  /** Overrides TOOL_ANSWER_MAX_CHARS (tests). */
  maxChars?: number
}

function sweep(dir: string, nowMs: number): void {
  try {
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name)
      try { if (nowMs - fs.statSync(file).mtimeMs > KEEP_MS) fs.unlinkSync(file) } catch { /* gone already */ }
    }
  } catch { /* no dir yet */ }
}

/** The directory answers are written to: this user's own, closed to others, created when missing. Throws when it is not safe. */
function safeAnswerDir(dir: string | undefined, nowMs: number): string {
  const uid = typeof process.getuid === 'function' ? process.getuid() : -1
  const target = dir ?? path.join(os.tmpdir(), `walnut-tool-answers-${uid}`)
  fs.mkdirSync(target, { recursive: true, mode: 0o700 })
  // An answer holds the user's data: only a directory of this user's own, closed to others.
  const st = fs.lstatSync(target)
  if (!st.isDirectory() || (uid >= 0 && st.uid !== uid) || (st.mode & 0o077) !== 0) throw new Error('unsafe answer dir')
  sweep(target, nowMs)
  return target
}

/** Writes one answer file (old ones swept, owner-only, never over another file) and returns its path, or undefined when it cannot. */
function writeAnswerFile(op: string, dir: string | undefined, ext: string, body: string | Buffer): string | undefined {
  try {
    const nowMs = Date.now()
    const target = safeAnswerDir(dir, nowMs)
    const name = `${op.replace(/[^a-z0-9_]/gi, '_')}-${nowMs.toString(36)}-${crypto.randomBytes(4).toString('hex')}.${ext}`
    const file = path.join(target, name)
    fs.writeFileSync(file, body, typeof body === 'string' ? { encoding: 'utf-8', mode: 0o600, flag: 'wx' } : { mode: 0o600, flag: 'wx' })
    return file
  } catch {
    return undefined
  }
}

/** The text of one tool answer: the payload as JSON when it fits, else a short note naming the file holding it. */
export function fitToolAnswer(payload: unknown, opts: FitOptions): string {
  const max = opts.maxChars ?? TOOL_ANSWER_MAX_CHARS
  const compact = JSON.stringify(payload) ?? 'null'
  if (compact.length <= max) {
    if (!opts.pretty) return compact
    const pretty = JSON.stringify(payload, null, 2) ?? compact
    return pretty.length <= max ? pretty : compact
  }
  const file = writeAnswerFile(opts.op, opts.dir, 'json', JSON.stringify(payload, null, 2))
  const obj = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : {}
  // A board's page is one long JSON string: Read cuts long lines, so name the exact way to get it whole.
  const board = obj.board && typeof obj.board === 'object' ? obj.board as Record<string, unknown> : undefined
  const htmlWay = file && typeof board?.html === 'string'
    ? `The page's exact html: jq -r .board.html ${file} (its version: jq .board.version ${file}). ` : ''
  const note = {
    too_big: true,
    op: opts.op,
    chars: compact.length,
    ...(typeof obj.outcome === 'string' ? { outcome: obj.outcome } : {}),
    ...(typeof obj.next === 'string' ? { next: obj.next } : {}),
    ...(file ? { file } : {}),
    hint: `The whole answer is ${compact.length.toLocaleString('en-US')} characters, more than one tool answer `
      + `carries (${max.toLocaleString('en-US')}). `
      + (file ? `It is in ${file}: read the part you need from there (jq, or Read with offset/limit). ` : '')
      + htmlWay
      + `Or ask ${opts.op} for less: its paging, limit, fields or parts arguments.`,
    head: compact.slice(0, HEAD_CHARS),
  }
  return JSON.stringify(note)
}

/** A picture an op answered with: what an MCP image block carries. */
export interface AnswerImage { data: string; mimeType: keyof typeof IMAGE_EXT }

const IMAGE_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' } as const

/** The picture a string holds when it is a base64 PNG, JPEG, WebP or GIF data URL. */
function parseImageDataUrl(v: unknown): AnswerImage | undefined {
  if (typeof v !== 'string') return undefined
  for (const mimeType of Object.keys(IMAGE_EXT) as Array<keyof typeof IMAGE_EXT>) {
    const head = `data:${mimeType};base64,`
    if (v.startsWith(head) && v.length > head.length) return { data: v.slice(head.length), mimeType }
  }
  return undefined
}

/** The first top-level field of an answer that holds an image data URL. */
function imageField(result: unknown): { key: string; image: AnswerImage } | undefined {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return undefined
  for (const [key, v] of Object.entries(result as Record<string, unknown>)) {
    const image = parseImageDataUrl(v)
    if (image) return { key, image }
  }
  return undefined
}

/** `result` without its image field, and `<field>_file: <path>` in its place (no path: `<field>_file` says why). */
function withImageNote(result: unknown, key: string, file: string | undefined): Record<string, unknown> {
  const { [key]: _data, ...rest } = result as Record<string, unknown>
  return { ...rest, [`${key}_file`]: file ?? 'not saved: the answer directory is not writable' }
}

/**
 * An agent never reads a picture as text: a 200 K data URL in a JSON answer is a file it cannot
 * view (2026-11-30: `browser screenshot inline` over MCP). The picture is written, decoded, to a
 * real image file in the answer directory and the field becomes the file's path. The picture comes
 * back too, for a client that can show it (an MCP image block). An answer with no image is returned as it is.
 */
export function takeAnswerImage(result: unknown, opts: { op: string; dir?: string }): { result: unknown; image?: AnswerImage; file?: string } {
  const found = imageField(result)
  if (!found) return { result }
  const file = writeAnswerFile(opts.op, opts.dir, IMAGE_EXT[found.image.mimeType], Buffer.from(found.image.data, 'base64'))
  return { result: withImageNote(result, found.key, file), image: found.image, ...(file ? { file } : {}) }
}

/** What the recorder measures for an agent client: the answer with its picture replaced by a path of the usual length, nothing written. */
export function answerWithImageNote(result: unknown): unknown {
  const found = imageField(result)
  if (!found) return result
  return withImageNote(result, found.key, path.join(os.tmpdir(), 'walnut-tool-answers-0000', 'browser-xxxxxxxx-xxxxxxxx.jpg'))
}

/** One tool result's content blocks, as MCP carries them: the picture (when the answer holds one) and the answer's text. */
export type ToolContent = Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }>

/** The content of one MCP tool answer: a picture shows as an image block, the rest as fitToolAnswer's text. */
export function toolAnswerContent(result: unknown, opts: FitOptions): ToolContent {
  const taken = takeAnswerImage(result, { op: opts.op, dir: opts.dir })
  const text = { type: 'text' as const, text: fitToolAnswer(taken.result, opts) }
  return taken.image ? [{ type: 'image', data: taken.image.data, mimeType: taken.image.mimeType }, text] : [text]
}

/** What `walnut tools call` prints for an agent: the answer with a picture swapped for the file holding it. */
export function answerForShell(result: unknown, opts: { op: string; dir?: string }): unknown {
  return takeAnswerImage(result, opts).result
}
