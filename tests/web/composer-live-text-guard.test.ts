/**
 * The composer's handlers rebuild its text from what the box holds now, never from the `value`
 * of the render they were made in (2026-11-11, the user: "even when that happens can we
 * guarantee the basic type, this is so core"). Under load a render lags the keys, so a handler
 * that splices a pick, a command, a dictation or a send out of render state puts back what was
 * typed since. Every handler reads `liveText()` (the textarea's own value).
 *
 * This lists every read of the render state `value` in ChatInput.tsx. A read the list does not
 * name (a new handler, a new splice) fails here: read `liveText()` instead, or, for a read that
 * only draws the render, add it below with why.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const FILE = path.resolve(__dirname, '../../web/src/components/chat/ChatInput.tsx')

/** Reads of `value` that only draw the render or mirror it, each with why. */
const RENDER_READS: Record<string, string> = {
  'const [value, setValue] = useSetOnChange(initialDraft.body);': 'the state itself',
  'const valueRef = useRef(value);': 'the mirror itself, read only through liveText',
  'valueRef.current = value;': 'the mirror that liveText falls back to when no box is mounted',
  '}, [value, fitForText, draftKey, boxKeeper]);': 'the fit effect is keyed on it; it reads the box itself',
  'value,': 'the pill layer draws the rendered text',
  'const hasInput = !!(value.trim() || hasAttachments);': 'draws the send button state',
  'const untouched = !!recallRef.current && recallRef.current.text === value && !hasAttachments;': 'draws the recall menu row',
  "const empty = (value === '' && !hasAttachments) || untouched;": 'draws the recall menu row',
  '{recallShown && recallShown.text === value && (': 'draws the recall hint',
}

function valueReads(src: string): string[] {
  const out: string[] = []
  for (const raw of src.split('\n')) {
    const line = raw.trim()
    if (line.startsWith('//') || line.startsWith('*') || line.startsWith('/*')) continue
    // `value` as its own name: not `.value`, `valueRef`, `onValueChange`, a CSS class.
    if (/(?<![.\w-])value(?![\w-])/.test(line.replace(/'[^']*'|"[^"]*"/g, ''))) out.push(line)
  }
  return out
}

describe('composer handlers read the live text', () => {
  it('every read of the render state value is a render read on the list', () => {
    const reads = valueReads(readFileSync(FILE, 'utf8'))
    const unlisted = reads.filter((l) => !(l in RENDER_READS))
    expect(unlisted, 'read liveText() in a handler, or list a render-only read in RENDER_READS').toEqual([])
  })

  it('the list names only reads that still exist', () => {
    const reads = new Set(valueReads(readFileSync(FILE, 'utf8')))
    expect(Object.keys(RENDER_READS).filter((l) => !reads.has(l))).toEqual([])
  })

  it('the box is written in two places, and each tells the owner', () => {
    // Told anywhere else (an effect on `value`, each handler), one way out is missed and the owner holds a text the box
    // does not: tests/web/composer-owner-told.test.ts.
    const src = readFileSync(FILE, 'utf8')
    const from = (name: string) => { const at = src.indexOf(`  const ${name} = `); return src.slice(at, src.indexOf('\n  }', at)) }
    const places = [from('applyText'), from('resetInput')]
    expect(src.split('setValue(').length - 1, 'writes of the drawn text').toBe(2)
    for (const body of places) expect(body.split('setValue(').length - 1).toBe(1)
    expect(places.map((body) => body.includes('tellValue('))).toEqual([true, true])
    // The one emptying that does not tell is a send's: dispatchSend tells once the handler has run, however it ends.
    expect(src.split('resetInput(true)').length - 1).toBe(1)
    expect(from('dispatchSend')).toMatch(/resetInput\(true\);[\s\S]*\n    try \{\n      const result = cb\([\s\S]*\n    \} finally \{[\s\S]*?\n      tellValue\(valueRef\.current, tableRef\.current\);\n    \}$/)
  })

  it('the handlers that splice text read liveText', () => {
    const src = readFileSync(FILE, 'utf8')
    for (const name of ['handleSelectCommand', 'handleMentionSelect', 'handleMentionSetQuery', 'handlePickRef', 'sendNow', 'landArrival', 'takeArrival', 'interruptNow']) {
      const at = src.indexOf(`const ${name} = `)
      expect(at, name).toBeGreaterThan(0)
      expect(src.slice(at, at + 400), name).toContain('liveText()')
    }
  })
})
