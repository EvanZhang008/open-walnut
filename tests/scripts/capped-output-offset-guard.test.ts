/**
 * A process's output kept to its last N characters is never searched from an offset taken off its
 * length.
 *
 * plugin-app-visibility.spec.ts kept its fixture's output as `output = (output + chunk).slice(-40_000)`
 * and waited for a restart's ready line in `output.slice(from)`, `from` being `output.length`
 * before the restart. Once the run had written 40,000 characters, `from` was the buffer's end for
 * good, the slice stayed empty, and "RESTART_API_READY never came" while the restarted server
 * answered (2026-12-17). A wait reads the child's own stream instead (that spec's waitFor).
 *
 * The guard: in a test file that caps a buffer that way, the buffer's `.length` and a `.slice()` of
 * it from a variable are refused; a `.slice(-N)` of its tail is fine.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const REPO = path.resolve(import.meta.dirname, '../..')
const SELF = path.relative(REPO, import.meta.filename)

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(p, out)
    else if (/\.(ts|mts|mjs|js)$/.test(entry.name)) out.push(p)
  }
  return out
}

/** Names a file caps to their tail: `x = \`${x}…\`.slice(-N)` or `x = (x + …).slice(-N)`. */
function cappedBuffers(text: string): string[] {
  const names = new Set<string>()
  for (const m of text.matchAll(/\b([A-Za-z_$][\w$]*)\s*=\s*`\$\{\1\}[^`]*`\.slice\(\s*-/g)) names.add(m[1]!)
  for (const m of text.matchAll(/\b([A-Za-z_$][\w$]*)\s*=\s*\(\s*\1\s*\+[^;\n]*\)\.slice\(\s*-/g)) names.add(m[1]!)
  return [...names]
}

/** Where a file reads a capped buffer by an offset: its length, or a slice from a variable. */
function offsetReads(text: string): string[] {
  const out: string[] = []
  const lines = text.split('\n')
  for (const name of cappedBuffers(text)) {
    const esc = name.replace(/\$/g, '\\$')
    const bad = new RegExp(`\\b${esc}\\.length\\b|\\b${esc}\\.(?:slice|substring|substr)\\(\\s*[A-Za-z_$]`)
    lines.forEach((line, i) => { if (bad.test(line)) out.push(`${i + 1}: ${line.trim()}`) })
  }
  return out
}

describe('a capped output buffer is never read by an offset', () => {
  it('finds the 2026-12-17 shape and lets a tail read through', () => {
    const before = [
      "child.stdout.on('data', (chunk) => { output = `${output}${String(chunk)}`.slice(-40_000) })",
      'const from = output.length',
      'if (output.slice(from).includes(marker)) resolve()',
      'reject(new Error(output.slice(-8000)))',
    ].join('\n')
    expect(cappedBuffers(before)).toEqual(['output'])
    expect(offsetReads(before)).toEqual(['2: const from = output.length', '3: if (output.slice(from).includes(marker)) resolve()'])
    expect(offsetReads('out = (out + chunk).slice(-1000)\nconst at = out.length')).toEqual(['2: const at = out.length'])
    expect(offsetReads("output = `${output}${String(chunk)}`.slice(-40_000)\nthrow new Error(output.slice(-8000))")).toEqual([])
  })

  it('no test file reads a capped buffer by an offset', () => {
    const found: string[] = []
    for (const file of walk(path.join(REPO, 'tests'))) {
      const rel = path.relative(REPO, file)
      if (rel === SELF) continue
      for (const hit of offsetReads(fs.readFileSync(file, 'utf8'))) found.push(`${rel}:${hit}`)
    }
    expect(found, 'wait on the child\'s own stream (plugin-app-visibility.spec.ts waitFor), or keep a count of what was written').toEqual([])
  })
})
