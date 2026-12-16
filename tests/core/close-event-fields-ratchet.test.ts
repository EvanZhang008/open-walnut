/**
 * Every task close event names the fields it set (`fields`, core/phase.ts phaseWriteFields).
 *
 * On the cloud companion, a task event is what its outbox sends to the Mac (web/server.ts). An event
 * with no `fields` goes as a whole-row snapshot, which the Mac's gate drops once its row moved on; a
 * drained create of the same task always moves it. 2026-12-16: closes made through the companion of
 * tasks it made while the Mac was away were dropped that way, and the starts kept for the Mac then ran
 * on tasks already done. This scans src/ for every emit of `task:completed` (directly, or through a
 * variable a ternary sets to it) and fails on one whose payload names no fields.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../../src')

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...sourceFiles(p))
    else if (/\.(ts|tsx)$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

/** The text of the call starting at `open` (the index of its `(`), up to its closing paren. */
function callText(src: string, open: number): string {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (c === '(') depth++
    else if (c === ')' && --depth === 0) return src.slice(open + 1, i)
  }
  return src.slice(open + 1)
}

/** The comma-separated parts of `text` at depth 0 (brackets, braces and parens nest; quotes are skipped). */
function topLevelArgs(text: string): string[] {
  const out: string[] = []
  let depth = 0
  let quote = ''
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; continue }
    if (c === "'" || c === '"' || c === '`') quote = c
    else if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c)) depth--
    else if (c === ',' && depth === 0) { out.push(text.slice(start, i).trim()); start = i + 1 }
  }
  out.push(text.slice(start).trim())
  return out
}

/** Every `bus.emit(...)` of a close event whose payload names no fields: `file:line`. */
function closeEmitsWithoutFields(files: string[]): string[] {
  const bad: string[] = []
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8')
    if (!src.includes('TASK_COMPLETED')) continue
    // Variables a ternary or assignment sets to the close event (`const eventName = ... TASK_COMPLETED ...`).
    const aliases = new Set<string>()
    // Across lines too (a ternary split over several lines), up to the statement's end.
    // The statement ends at a `;` or at a line that starts another statement (files without semicolons).
    const alias = /(?:const|let)\s+(\w+)\s*=(?:(?!\n\s*(?:const|let|var|function|if|for|return|await|bus)\b)[^;])*?EventNames\.TASK_COMPLETED/g
    for (const m of src.matchAll(alias)) aliases.add(m[1]!)
    for (const m of src.matchAll(/bus\.emit\(/g)) {
      const open = m.index! + m[0].length - 1
      const args = callText(src, open)
      const [first = '', payload = ''] = topLevelArgs(args)
      const isClose = first === 'EventNames.TASK_COMPLETED' || /^['"`]task:completed['"`]$/.test(first) || aliases.has(first)
      if (!isClose) continue
      // The payload object itself names its fields (a top-level key); a list written out names the phase.
      const parts = payload.startsWith('{') ? topLevelArgs(payload.slice(1, -1)) : []
      const fieldsPart = parts.find((k) => k.split(':')[0]!.trim() === 'fields')
      const value = fieldsPart?.includes(':') ? fieldsPart.slice(fieldsPart.indexOf(':') + 1).trim() : fieldsPart
      const listWithoutPhase = !!value && value.startsWith('[') && !/'phase'|"phase"|phaseWriteFields\(/.test(value)
      if (!value || listWithoutPhase) bad.push(`${path.relative(ROOT, file)}:${src.slice(0, m.index).split('\n').length}`)
    }
  }
  return bad
}

describe('task close events name their fields', () => {
  it('no emit of task:completed in src/ goes without fields', () => {
    expect(closeEmitsWithoutFields(sourceFiles(ROOT))).toEqual([])
  })

  it('the scan finds a close emit with no fields, direct or through a variable', () => {
    const dir = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? '/tmp'), 'close-ratchet-'))
    try {
      const f = path.join(dir, 'probe.ts')
      fs.writeFileSync(f, [
        "bus.emit(EventNames.TASK_COMPLETED, { task }, ['web-ui'], { source: 'probe' })",
        "const eventName = phase === 'COMPLETE' ? EventNames.TASK_COMPLETED : EventNames.TASK_UPDATED",
        "bus.emit(eventName, { task, by: writerOf(w) }, ['web-ui'], { source: 'probe' })",
        "bus.emit(EventNames.TASK_COMPLETED, { task, fields: phaseWriteFields('COMPLETE') }, ['web-ui'], { source: 'probe' })",
        "bus.emit(EventNames.TASK_COMPLETED, { task, fields: [] }, ['web-ui'], { source: 'probe' })",
        'const nextName = done',
        '  ? EventNames.TASK_COMPLETED',
        '  : EventNames.TASK_UPDATED',
        "bus.emit(nextName, { task }, ['web-ui'], { source: 'probe', fields: ['x'] })",
        "bus.emit('task:completed', { task }, ['web-ui'])",
        "bus.emit(EventNames.TASK_COMPLETED, { task, fields: ['completed_at'] }, ['web-ui'])",
        "bus.emit(EventNames.TASK_COMPLETED, { task: t, fields }, ['web-ui'])",
      ].join('\n'))
      expect(closeEmitsWithoutFields([f]).map((s) => s.split(':').pop())).toEqual(['1', '3', '5', '9', '10', '11'])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
