/**
 * The class "a place in the page that opens a microphone or a camera", read from the source: every
 * call under web/src of openCapture( (web/src/utils/capture-open.ts, the one way to open one) and
 * of the browser's own getUserMedia( and getDisplayMedia(, each with its first argument as written.
 * A plugin of the store runs in the same page and cannot import the page's module: its calls are
 * read the same way (pluginCaptureCalls), and capture-open.test.ts lists the one file of each
 * plugin that may ask the browser and holds it to the same order.
 *
 * Four ratchets judge the same members by it, so a new opener meets all four at once:
 *   tests/web/capture-open.test.ts                         no device is asked for in a press's own task
 *   tests/web/mic-constraints-ratchet.test.ts              what each asks for
 *   tests/web/capture-ends-with-its-owner-ratchet.test.ts  each ends with its owner
 *   tests/core/stt-media-hold-ratchet.test.ts              each mic holds the music off
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const ROOT = path.resolve(__dirname, '../..')

/** The module that asks the browser; every other file opens a device through its openCapture. */
export const CAPTURE_OPEN_MODULE = 'web/src/utils/capture-open.ts'

export type CaptureFn = 'openCapture' | 'getUserMedia' | 'getDisplayMedia'
const CAPTURE_FNS: ReadonlySet<string> = new Set<CaptureFn>(['openCapture', 'getUserMedia', 'getDisplayMedia'])

export interface CaptureCall {
  /** Path from the repository root, with forward slashes. */
  file: string
  fn: CaptureFn
  /** The first argument's source text ('' when the call has none). */
  firstArg: string
  line: number
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) out.push(full)
  }
  return out
}

/** The capture calls of one source text (a call, never a mention: `mediaDevices?.getUserMedia` read as a value is none). */
export function captureCallsIn(file: string, source: string): CaptureCall[] {
  const out: CaptureCall[] = []
  if (!/openCapture|getUserMedia|getDisplayMedia/.test(source)) return out
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n)) {
      const callee = n.expression
      const name = ts.isIdentifier(callee) ? callee.text
        : ts.isPropertyAccessExpression(callee) ? callee.name.text
        : ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression) ? callee.argumentExpression.text
        : ''
      if (CAPTURE_FNS.has(name)) {
        out.push({
          file, fn: name as CaptureFn,
          firstArg: n.arguments[0]?.getText(sf) ?? '',
          line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1,
        })
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}

/** Every capture call under web/src. */
export function captureCalls(): CaptureCall[] {
  return walk(path.join(ROOT, 'web/src')).flatMap((full) =>
    captureCallsIn(path.relative(ROOT, full).split(path.sep).join('/'), fs.readFileSync(full, 'utf8')))
}

/** Every capture call in the sources of the store's plugins (plugin-store/<plugin>/src). */
export function pluginCaptureCalls(): CaptureCall[] {
  const store = path.join(ROOT, 'plugin-store')
  return fs.readdirSync(store, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(store, entry.name, 'src')))
    .flatMap((entry) => walk(path.join(store, entry.name, 'src')))
    .flatMap((full) => captureCallsIn(path.relative(ROOT, full).split(path.sep).join('/'), fs.readFileSync(full, 'utf8')))
}

/** The files that open a device (through openCapture), sorted. */
export function captureOpeners(calls: CaptureCall[] = captureCalls()): string[] {
  return [...new Set(calls.filter((c) => c.fn === 'openCapture').map((c) => c.file))].sort()
}
