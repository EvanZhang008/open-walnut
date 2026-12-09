/**
 * The phone's voice recording history is never scanned on the main thread.
 *
 * 2026-12-09: the iPhone froze three times in three minutes (6 to 18 s each, "main thread
 * unresponsive") right after a session page opened or a dictation landed. Every take is kept
 * since 2026-10-11, so `VoiceRecordingStore.pending()` and `history()` read every recording on
 * disk, and the scan grows with each one. `VoiceRecorder.refreshPending()` ran that scan on the
 * main thread whenever a composer appeared, and first waited on the store's queue behind the
 * scans each dictation box had queued there.
 *
 * Now main-actor code reads the unfinished takes only through `VoicePendingScans` (one scan off
 * the main thread, shared by everyone asking at once), and a scan takes the store's queue one
 * recording at a time. This fails when:
 *  - any app source calls `pending()` or `history()` outside a `Task.detached { ... }` block (a
 *    direct call from a view, the recorder or Talk would scan on the main thread again);
 *  - the scan stops releasing the queue between recordings;
 *  - `VoicePendingScans` stops running its scan detached from the caller.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const root = join(import.meta.dirname, '../../ios-native')
const appDirs = ['Walnut', 'WalnutShare', 'WalnutWidgets', 'WalnutAutoFill', 'Shared']

function swiftFiles(dir: string): string[] {
  const out: string[] = []
  let names: string[] = []
  try {
    names = readdirSync(dir)
  } catch {
    return out
  }
  for (const name of names) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...swiftFiles(p))
    else if (name.endsWith('.swift')) out.push(p)
  }
  return out
}

/** Source without its comments, so a word in a comment never counts as code. */
const code = (src: string) =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => l.replace(/\/\/.*$/, ''))
    .join('\n')

interface Source { rel: string; src: string }
const files: Source[] = appDirs.flatMap((d) =>
  swiftFiles(join(root, d)).map((p) => ({ rel: relative(root, p), src: code(readFileSync(p, 'utf8')) })),
)

/** A scan call counts as off the main thread only inside a `Task.detached { ... }` block: one of
 *  the braces that enclose the call opens on a line that starts a detached task. */
export function mainThreadScans(sources: Source[]): string[] {
  const found: string[] = []
  const call = /(^|[^\w])(?:[\w.]+\.)?(pending|history)\(\)/g
  for (const { rel, src } of sources) {
    for (const m of src.matchAll(call)) {
      const at = (m.index ?? 0) + m[1].length
      const lineStart = src.lastIndexOf('\n', at) + 1
      if (/\bfunc\s+$/.test(src.slice(lineStart, at))) continue // a declaration, not a call
      if (!insideDetached(src, at)) {
        const line = src.slice(0, at).split('\n').length
        found.push(`${rel}:${line}: ${src.slice(lineStart, src.indexOf('\n', at)).trim()}`)
      }
    }
  }
  return found
}

function insideDetached(src: string, at: number): boolean {
  let depth = 0
  for (let i = at - 1; i >= 0; i--) {
    const ch = src[i]
    if (ch === '}') depth++
    else if (ch === '{') {
      if (depth > 0) { depth--; continue }
      const lineStart = src.lastIndexOf('\n', i) + 1
      if (/Task\.detached\b/.test(src.slice(lineStart, i))) return true
    }
  }
  return false
}

describe('voice recording history is scanned off the main thread', () => {
  it('reads the app sources', () => {
    expect(files.some((f) => f.rel.endsWith('Core/VoiceRecorder.swift'))).toBe(true)
  })

  it('no app code calls pending() or history() outside a detached task', () => {
    expect(mainThreadScans(files)).toEqual([])
  })

  it('catches a direct scan from main-actor code', () => {
    const sample = { rel: 'Sample.swift', src: 'func refreshPending() {\n    let recs = store.pending().filter { ok($0) }\n}' }
    expect(mainThreadScans([sample])).toHaveLength(1)
    const detached = { rel: 'Sample.swift', src: 'let recs = await Task.detached {\n    store.pending()\n}.value' }
    expect(mainThreadScans([detached])).toEqual([])
    const after = { rel: 'Sample.swift', src: 'Task.detached { log() }\nlet recs = store.pending()' }
    expect(mainThreadScans([after]), 'a detached task on the line above does not cover the call').toHaveLength(1)
    const bare = { rel: 'Sample.swift', src: 'func count() -> Int {\n    pending().count\n}' }
    expect(mainThreadScans([bare]), 'a call with no receiver counts too').toHaveLength(1)
  })

  it('a scan takes the store queue one recording at a time', () => {
    const store = files.find((f) => f.rel.endsWith('Core/VoiceRecordingHistory.swift'))
    expect(store).toBeDefined()
    const scan = store!.src.match(/private func scan\([\s\S]*?\n {4}\}/)?.[0] ?? ''
    expect(scan, 'the scan function').not.toBe('')
    expect(scan).toMatch(/compactMap \{ id in Self\.io\.sync \{/)
    expect(store!.src).not.toMatch(/Self\.io\.sync \{ listUnlocked\(\)/)
  })

  it('main-actor callers read the unfinished takes through VoicePendingScans', () => {
    const recorder = files.find((f) => f.rel.endsWith('Core/VoiceRecorder.swift'))!.src
    const recount = recorder.match(/func recountPending\(\) async \{[\s\S]*?\n {4}\}/)?.[0] ?? ''
    expect(recount).toMatch(/VoicePendingScans\.shared\.pending\(in: store\)/)
    const talk = files.find((f) => f.rel.endsWith('Talk/TalkRecorder.swift'))!.src
    expect(talk).toMatch(/func keptTakeIDs\(\) async -> \[String\]/)
  })
})
