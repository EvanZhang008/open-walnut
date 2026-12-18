/**
 * No Blob is made only to read its size.
 *
 * The WS client measured every RPC frame with `new Blob([body]).size` (web/src/api/ws.ts, until
 * 2026-12-18). In Chromium making a Blob registers it with the browser process by a synchronous
 * call, so the page's main thread waited on another process once per RPC: a send, a chat opening,
 * each key typed into a terminal, the logger's flush every two seconds. A trace of the idle page
 * showed that call as the longest task of its window.
 *
 * The scan: every `new Blob(...)` in the product's source whose value is used for nothing but its
 * `size`, read straight off it or kept in a variable that is only ever asked for its size. A Blob
 * that goes somewhere (an upload, a download link, the clipboard, a beacon) is what a Blob is for
 * and is not counted, whatever else reads its size.
 *
 * The fix for a new hit: count instead. For a string, `utf8ByteLength` or `fitsUtf8Bytes`
 * (web/src/utils/utf8-bytes.ts; on the server `Buffer.byteLength`); for parts that are Blobs or
 * buffers, add up their own `size` or `byteLength`.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const REPO = path.resolve(__dirname, '../..')
/** Where the product's own source lives (the page, the server, the packages, the plugins, the desktop shells). */
const ROOTS = ['web/src', 'src', 'packages', 'plugin-store', 'examples', 'desktop', 'desktop-windows', 'site']
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'vendor', '__tests__', 'tests', '.git'])

function sourceFiles(dir: string, out: string[] = []): string[] {
  const abs = path.join(REPO, dir)
  if (!fs.existsSync(abs)) return out
  for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) sourceFiles(rel, out) }
    else if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(e.name) && !/\.(test|spec)\./.test(e.name) && !e.name.endsWith('.d.ts')) out.push(rel)
  }
  return out
}

/** `(x)`, `x!`, `x as T`: the same value. */
const sameValue = (n: ts.Node): boolean => ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) || ts.isAsExpression(n)

/** The outermost node that is still the value of `n`. */
function unwrapped(n: ts.Node): ts.Node {
  let cur = n
  while (sameValue(cur.parent)) cur = cur.parent
  return cur
}

/** Whether the value of `n` is used only to read its `size`: `n.size`, `n?.size`, `n['size']`. */
function onlySizeRead(n: ts.Node): boolean {
  const value = unwrapped(n)
  const p = value.parent
  if (ts.isPropertyAccessExpression(p) && p.expression === value) return p.name.text === 'size'
  if (ts.isElementAccessExpression(p) && p.expression === value) return ts.isStringLiteralLike(p.argumentExpression) && p.argumentExpression.text === 'size'
  return false
}

/** Each Blob in `src` that is made only to be measured, as `line: the statement's first line`. */
function blobsMadeToMeasure(file: string, src: string): string[] {
  const kind = /\.(tsx|jsx)$/.test(file) ? ts.ScriptKind.TSX : /\.ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JS
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, kind)
  const hits: string[] = []
  const at = (n: ts.Node): string => {
    const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line
    return `${line + 1}: ${src.split('\n')[line]!.trim()}`
  }
  const visit = (n: ts.Node): void => {
    if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'Blob') {
      const value = unwrapped(n)
      const decl = value.parent
      if (onlySizeRead(n)) hits.push(at(n))
      else if (ts.isVariableDeclaration(decl) && decl.initializer === value && ts.isIdentifier(decl.name)) {
        // Kept in a variable: every later use of that name, in the block that declares it.
        const name = decl.name.text
        const scope = decl.parent.parent.parent
        const uses: ts.Identifier[] = []
        const find = (m: ts.Node): void => {
          if (ts.isIdentifier(m) && m.text === name && m !== decl.name && m.getStart(sf) > decl.getEnd()) uses.push(m)
          ts.forEachChild(m, find)
        }
        find(scope)
        if (uses.length > 0 && uses.every(onlySizeRead)) hits.push(at(n))
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return hits
}

describe('no Blob is made only to read its size', () => {
  it('the scan sees the ways it has been written, and leaves a Blob that goes somewhere alone', () => {
    const hit = (code: string): number => blobsMadeToMeasure('made.ts', code).length
    // The line this guard was written for.
    expect(hit('const frameBytes = new Blob([body]).size;')).toBe(1)
    expect(hit('if (new Blob([a, b], { type: "text/plain" }).size > cap) refuse();')).toBe(1)
    expect(hit('const n = (new Blob([s]))["size"];')).toBe(1)
    expect(hit('const n = new Blob([s])!.size;')).toBe(1)
    expect(hit('function f(s: string) {\n  const b = new Blob([s]);\n  return b.size > 10 ? b.size : 0;\n}')).toBe(1)
    expect(hit('const b = new Blob(\n  [s],\n);\nlog(b.size);')).toBe(1)
    // A Blob that is sent, linked or stored is used as a Blob, whatever else reads its size.
    expect(hit('const clip = new Blob(chunks);\nif (clip.size <= sent) return;\nupload(clip);')).toBe(0)
    expect(hit('navigator.sendBeacon(url, new Blob([body], { type: "application/json" }));')).toBe(0)
    expect(hit('const url = URL.createObjectURL(new Blob([text]));')).toBe(0)
    expect(hit('const blob = new Blob(parts);\nreturn { blob, bytes: blob.size };')).toBe(0)
    // Words about it are not code.
    expect(hit('// const n = new Blob([s]).size\n/* new Blob([s]).size */\nconst t = "new Blob([s]).size";')).toBe(0)
    // Another object's size is not a Blob's.
    expect(hit('const n = new Set(xs).size + new Map(ys).size;')).toBe(0)
  })

  it('no source file makes one', () => {
    const files = ROOTS.flatMap((root) => sourceFiles(root))
    // The scan reads the tree it means to: the page's source is there, and so are the Blobs it makes on purpose.
    expect(files).toContain('web/src/api/ws.ts')
    const withBlob = files.filter((f) => fs.readFileSync(path.join(REPO, f), 'utf8').includes('new Blob('))
    expect(withBlob.length).toBeGreaterThan(10)
    const hits = withBlob.flatMap((f) => blobsMadeToMeasure(f, fs.readFileSync(path.join(REPO, f), 'utf8')).map((h) => `${f}:${h}`))
    expect(hits, 'a Blob made only to read its size: count the bytes instead (web/src/utils/utf8-bytes.ts), see the head of this file').toEqual([])
  })
})
