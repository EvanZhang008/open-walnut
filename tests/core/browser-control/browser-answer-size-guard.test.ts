/**
 * An image an op answers with never reaches an agent as text, on any agent surface, and the size the
 * real-use recorder measures is what the agent gets.
 *
 * 2026-11-30: an agent's `browser {"action":"screenshot","annotate":true,"inline":true}` came back
 * with `image: "data:image/jpeg;base64,..."` (218,849 characters) inside the JSON. The op answers
 * `inline` whole (the `walnut browser` command saves the picture itself), so no cap applied, and the
 * MCP server saved the 220 K JSON to a file the agent could not view as an image.
 *
 * The guard runs EVERY action of the op (read from the registered op's own input schema, so a new
 * action is covered) over an oversized body, the way an agent reads it: mapResult, agentAnswer for
 * each agent surface, with and without `inline`, then the client's swap of a picture for a file; what
 * is left must fit what that surface's harness keeps. The unit tests hold the helpers.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { getOp } from '../../../src/ops/index.js'
import { ANSWER_SURFACES, ANSWER_SURFACE_NAMES, agentAnswer, answerFit, answersWhole, printedSize, type AnswerSurface } from '../../../src/ops/answer.js'
import { PROGRAM_CLIENT, answerSize } from '../../../src/lib/tool-answer-size.js'
import { answerForShell, answerWithImageNote, takeAnswerImage, toolAnswerContent } from '../../../src/lib/tool-answer-fit.js'

let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-answer-size-')) })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })
// The cases are synchronous and about 300 of them run back to back: without a turn of the loop
// between them they held the worker for 22 s of CPU, 50 s at load 150, near vitest's 60 s RPC timeout.
afterEach(() => new Promise<void>((resolve) => { setImmediate(resolve) }))

const op = () => getOp('browser')!
/** Every action of the op, from the registered op's own input schema. */
const actions = (): string[] => [...(op().input.action as z.ZodEnum<Record<string, string>>).options]

// Sizes: each text, list and picture below is over twice what the surface's harness keeps ON ITS
// OWN, so no single field can slip through uncut, and the whole body is many times over (it still
// takes the cutter's one-walk coarse cut first, as a page of megabytes does). 2026-12-11: the bodies
// were 37 MB each (300 KB texts in 81 fields, 1.6 MB lists, a 1 MB picture), built and cut twice per
// case: the file took 220 to 250 s and its synchronous cuts held the worker past vitest's RPC
// timeout ("Timeout calling onTaskUpdate") with every test passing.
const BYTES = Buffer.alloc(75_000, 7)
const JPEG_URL = `data:image/jpeg;base64,${BYTES.toString('base64')}`
/** A page's text over twice what `surface`'s harness keeps. */
const HUGE: Record<AnswerSurface, string> = Object.fromEntries(
  ANSWER_SURFACE_NAMES.map((s) => [s, 'word '.repeat(Math.ceil((2 * ANSWER_SURFACES[s].keeps) / 5))]),
) as Record<AnswerSurface, string>
const LARGEST: AnswerSurface = ANSWER_SURFACE_NAMES.reduce((a, b) => (ANSWER_SURFACES[b].keeps > ANSWER_SURFACES[a].keeps ? b : a))

/** Every field name the op reads off the extension's answer, from its own source. */
const fieldsTheOpReads = (() => {
  let keys: string[] | undefined
  return (): string[] => {
    if (keys) return keys
    const src = fs.readFileSync(path.resolve(__dirname, '../../../src/ops/browser.ts'), 'utf8')
    const found = new Set<string>()
    for (const m of src.matchAll(/\b(?:body|b)\.([a-z_][a-z0-9_]*)/gi)) found.add(m[1])
    return (keys = [...found])
  }
})()

const LISTS = new Set(['labels', 'tabs', 'requests', 'messages', 'fields', 'uploaded', 'filled', 'downloads', 'items', 'matches'])

/** What the extension could answer for one action when the page is far over what `surface` keeps. */
function oversizedBody(args: Record<string, unknown>, surface: AnswerSurface = LARGEST): Record<string, unknown> {
  // What the extension answers a picture is the picture and its small facts: the page's words are not in it.
  // Named by the action here, never by the op's own whole_for rule, so a rule that lets another action through is caught.
  // Its labels are as many as the extension numbers (page-annotate.ts ANNOTATE_MAX 150, names clipped to 80).
  if ((args.action === 'screenshot' || args.action === 'zoom') && args.inline === true) {
    return { tab: 3, url: 'https://shop.example.test/cart', title: 'Cart', width: 800, height: 600, image: JPEG_URL, annotated: true, labels: Array.from({ length: 150 }, (_, i) => ({ label: i + 1, ref: `e${1000 + i}`, role: 'button', name: 'n'.repeat(80) })) }
  }
  const huge = HUGE[surface]
  const body: Record<string, unknown> = { tab: 3, url: 'https://shop.example.test/cart', image: JPEG_URL }
  for (const k of [...fieldsTheOpReads(), 'text', 'snapshot', 'body', 'items', 'result', 'value', 'page_text']) {
    if (k === 'tab' || k === 'url' || k === 'image') continue
    // One list keeps rows of 2,000 characters, which the coarse cut leaves and the finer passes cut inside the list.
    const row = k === 'items' ? 2_000 : 100
    body[k] = LISTS.has(k) ? Array.from({ length: 400 }, (_, i) => ({ ref: `e${i}`, name: huge.slice(0, row), text: huge.slice(0, row) })) : huge
  }
  body.page_text = { text: huge, scope: 'main content' }
  body.result = { rows: Array.from({ length: 2_000 }, (_, i) => ({ i, text: huge.slice(0, 50) })) }
  return body
}

/** What an agent on `surface` gets: the shaped answer (what the recorder measures) and the text the client prints from it. */
function agentAnswerOf(action: string, extra: Record<string, unknown>, surface: AnswerSurface): { shaped: unknown; read: unknown } {
  const args = { action, ...extra }
  const mapped = op().mapResult!({ args, body: oversizedBody(args, surface), answer: answerFit(op(), surface), surface } as never)
  const shaped = agentAnswer(op(), args, mapped, false, surface)
  return { shaped, read: answerForShell(shaped, { op: 'browser', dir }) }
}

/** What an agent reads on `surface`, the way the server and the client make it. */
const agentReads = (action: string, extra: Record<string, unknown>, surface: AnswerSurface): unknown => agentAnswerOf(action, extra, surface).read

describe('guard: no browser action answers an agent more than its harness keeps', () => {
  it('reads the actions from the op (the registry still holds them)', () => {
    expect(actions().length).toBeGreaterThan(30)
    expect(actions()).toEqual(expect.arrayContaining(['screenshot', 'zoom', 'text', 'snapshot', 'evaluate']))
    expect(fieldsTheOpReads()).toEqual(expect.arrayContaining(['page_text', 'title']))
  })

  it('every oversized field is over twice what its surface keeps on its own, and the body far over', () => {
    for (const surface of ANSWER_SURFACE_NAMES) {
      const keeps = ANSWER_SURFACES[surface].keeps
      const body = oversizedBody({ action: 'text' }, surface)
      for (const [k, v] of Object.entries(body)) {
        if (k === 'tab' || k === 'url') continue
        expect(JSON.stringify(v).length, `${k} on ${surface}`).toBeGreaterThan(2 * keeps)
      }
      expect(JSON.stringify(body).length, surface).toBeGreaterThan(100 * keeps)
    }
    expect(JPEG_URL.length).toBeGreaterThan(2 * ANSWER_SURFACES[LARGEST].keeps)
  })

  for (const action of actions()) {
    for (const surface of ANSWER_SURFACE_NAMES) {
      for (const extra of [{}, { inline: true }, { inline: true, annotate: true }, { inline: true, all: true, format: 'png' }]) {
        it(`${action} on ${surface} ${JSON.stringify(extra)}: what the agent reads fits`, () => {
          const { shaped, read } = agentAnswerOf(action, extra, surface)
          const size = printedSize(read, surface)
          expect(size, `${action} ${JSON.stringify(extra)} on ${surface} reads ${size}, keeps ${ANSWER_SURFACES[surface].keeps}`).toBeLessThanOrEqual(ANSWER_SURFACES[surface].keeps)
          expect(JSON.stringify(read), `${action} left a data URL in what an agent reads`).not.toContain('data:image/')
          // What the recorder measures is the same text: the shaped answer, before the client swaps the picture.
          const measured = answerSize(shaped, surface)
          expect(measured.overLimit, `${action} ${JSON.stringify(extra)} on ${surface}`).toBe(false)
        })
      }
    }
  }

  it('an annotated inline picture keeps its first labels and says how many more there are', () => {
    for (const surface of ANSWER_SURFACE_NAMES) {
      // The page's labels are in the page frame's data (page-frame.ts).
      const read = (agentReads('screenshot', { inline: true, annotate: true }, surface) as { external_content: { data: Record<string, unknown> } }).external_content.data
      const listed = (read.labels as unknown[] | undefined)?.length ?? 0
      expect(listed, surface).toBeGreaterThan(0)
      expect(listed + Number(read.labels_more ?? 0), surface).toBe(150)
      if (surface === 'cli') expect(read.labels_more, 'a shell keeps about 10 KB: some labels are left out').toBeGreaterThan(0)
    }
    // A program (the `walnut browser` command) names no surface and keeps every label.
    const program = op().mapResult!({ args: { action: 'screenshot', inline: true }, body: oversizedBody({ action: 'screenshot', inline: true }) } as never) as Record<string, unknown>
    expect(JSON.stringify(program)).toContain('"label":150')
  })

  it('every agent client swaps a picture before it prints (a new print path must too)', () => {
    const root = path.resolve(import.meta.dirname, '../../..')
    const read = (f: string) => fs.readFileSync(path.join(root, f), 'utf-8')
    for (const f of ['src/mcp/tools.ts', 'src/providers/walnut-mcp-stdio.ts']) {
      expect(read(f), f).toContain('toolAnswerContent(')
      expect(read(f), f).not.toMatch(/\bfitToolAnswer\(/)
    }
    expect(read('src/providers/wn-cli.ts')).toMatch(/cliAnswerText\(answerForShell\(resp\.result/)
    expect(read('src/commands/tools.ts')).toMatch(/forAgent \? answerForShell\(r\.result/)
  })

  it('a picture answered inline is saved where the agent can open it, whole', () => {
    const read = agentReads('screenshot', { inline: true }, 'cli') as Record<string, unknown>
    const file = String(read.image_file)
    expect(path.dirname(file)).toBe(dir)
    expect(file).toMatch(/\.jpg$/)
    expect(fs.readFileSync(file).equals(BYTES)).toBe(true)
  })
})

describe('the client swap of a picture for a file', () => {
  const PNG = Buffer.from('\x89PNG\r\n\x1a\nfake body')
  const png = `data:image/png;base64,${PNG.toString('base64')}`

  it('a PNG and a JPEG are written with the right bytes, owner-only, and the field names the file', () => {
    for (const [url, bytes, ext, mime] of [[png, PNG, 'png', 'image/png'], [JPEG_URL, BYTES, 'jpg', 'image/jpeg']] as const) {
      const out = takeAnswerImage({ ok: true, image: url, tab: 2 }, { op: 'browser', dir })
      const note = out.result as Record<string, unknown>
      expect(note.image).toBeUndefined()
      expect(note.ok).toBe(true)
      expect(note.tab).toBe(2)
      expect(String(note.image_file)).toMatch(new RegExp(`^${dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/browser-.*\\.${ext}$`))
      expect(out.file).toBe(note.image_file)
      expect(fs.readFileSync(out.file!).equals(bytes)).toBe(true)
      expect(fs.statSync(out.file!).mode & 0o077).toBe(0)
      expect(out.image).toEqual({ data: bytes.toString('base64'), mimeType: mime })
    }
  })

  it('any top-level field holding a picture is taken; other fields stay as they are', () => {
    const out = takeAnswerImage({ shot: png, note: 'data:text/plain;base64,AAAA', other: 'image' }, { op: 'x', dir })
    expect(out.result).toMatchObject({ note: 'data:text/plain;base64,AAAA', other: 'image' })
    expect((out.result as Record<string, unknown>).shot_file).toBeTypeOf('string')
    const plain = { image: 'not a picture', nested: { image: png } }
    expect(takeAnswerImage(plain, { op: 'x', dir })).toEqual({ result: plain })
    expect(fs.readdirSync(dir).length).toBe(1)
    expect(answerForShell('text', { op: 'x', dir })).toBe('text')
    expect(answerForShell(null, { op: 'x', dir })).toBe(null)
  })

  it('a directory that cannot be written still drops the data URL and says so', () => {
    const blocker = path.join(dir, 'file')
    fs.writeFileSync(blocker, 'x')
    const out = takeAnswerImage({ image: png }, { op: 'browser', dir: path.join(blocker, 'sub') })
    expect(JSON.stringify(out.result)).not.toContain('data:image')
    expect(out.file).toBeUndefined()
    expect(out.image?.mimeType).toBe('image/png')
  })
})

describe('the MCP content of an answer', () => {
  it('a picture is an image block and a small text; no picture is the one text as before', () => {
    const withImage = toolAnswerContent({ ok: true, image: JPEG_URL }, { op: 'browser', dir })
    expect(withImage).toHaveLength(2)
    expect(withImage[0]).toEqual({ type: 'image', data: BYTES.toString('base64'), mimeType: 'image/jpeg' })
    const text = withImage[1] as { type: 'text'; text: string }
    expect(text.type).toBe('text')
    expect(text.text.length).toBeLessThan(500)
    expect(JSON.parse(text.text).image_file).toMatch(/\.jpg$/)
    expect(toolAnswerContent({ ok: true, n: 1 }, { op: 'browser', dir })).toEqual([{ type: 'text', text: '{"ok":true,"n":1}' }])
    expect(fs.readdirSync(dir)).toHaveLength(1)
  })
})

describe('what the recorder measures, per client', () => {
  const answer = { ok: true, image: JPEG_URL }

  it('an agent client measures the file path it reads; a program and an unknown client measure the answer itself', () => {
    for (const client of ['mcp', 'cli'] as const) {
      const m = answerSize(answer, client)
      expect(m.size).toBeLessThan(400)
      expect(m.overLimit).toBe(false)
    }
    expect(answerSize(answer, PROGRAM_CLIENT).size).toBeGreaterThan(JPEG_URL.length)
    expect(answerSize(answer, 'unknown').overLimit).toBe(true)
    expect(answerWithImageNote({ ok: true })).toEqual({ ok: true })
  })

  it('a program reading the same answer still gets the data URL', () => {
    const mapped = op().mapResult!({ args: { action: 'screenshot', inline: true }, body: { tab: 1, image: JPEG_URL } } as never) as Record<string, unknown>
    expect(mapped.image).toBe(JPEG_URL)
    expect(answersWhole(op(), { action: 'screenshot', inline: true })).toBe(true)
    expect(answersWhole(op(), { action: 'text', inline: true })).toBe(false)
  })
})
