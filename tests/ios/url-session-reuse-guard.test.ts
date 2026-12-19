/**
 * The phone talks to its Walnut server over sessions it keeps, never one built for a page or a call.
 *
 * A URLSession keeps its own connections. `WalnutAPI()` built one in every init (109 call sites),
 * so each page that opened, and each call that made its own client, set up a whole TCP and TLS
 * connection before its first byte. 2026-12-19, build 303 on the owner's phone: opening a session
 * for the first time waited 0.55 s before its transcript read even left the phone, while reads on
 * an older client answered in 40 ms; the page's rows came 0.8 to 1 s after the tap.
 *
 * Read from the source: every `URLSession(configuration:` in the app is either kept (a `static
 * let`, or the static factory such a `let` calls) or listed below with why it builds its own, so a
 * new per-page or per-call session fails here.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const root = join(import.meta.dirname, '../../ios-native')
/** The app and its extensions (test targets left out). */
const TARGETS = ['Walnut', 'Shared', 'WalnutAutoFill', 'WalnutShare', 'WalnutWidgets']

function swiftFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...swiftFiles(p))
    else if (name.endsWith('.swift')) out.push(p)
  }
  return out
}

/** A file's lines as code: block comments blanked (their line breaks kept), each `//` comment left out. */
const codeLines = (src: string) =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''))
    .split('\n')
    .map((l) => l.replace(/\/\/.*$/, '').trim())

/**
 * Sessions built on purpose, one per use: the file, how many sites it may have, and why it cannot
 * share. Counted, so a new per-call session in one of these files fails too.
 */
const OWN_SESSION: Record<string, { sites: number; why: string }> = {
  // A live stream's stall watchdog ends a dead connection with invalidateAndCancel; on a shared
  // session the next stream could be handed that same dead connection.
  'Walnut/API/SSEClient.swift': { sites: 1, why: 'a stream ends its own connection when it stalls' },
  'Walnut/API/EventsFeedClient.swift': { sites: 1, why: 'a stream ends its own connection when it stalls' },
  // Each image load is its own delegate (progress, the bytes as they come).
  'Walnut/Markdown/AttachmentImageView.swift': { sites: 1, why: 'an image load is the session delegate' },
  // A test's own URLProtocol classes need a session of their own; every app client shares.
  'Walnut/API/WalnutAPI.swift': { sites: 1, why: 'a test client with its own protocol classes' },
}

interface Site {
  file: string
  line: number
  code: string
  kept: boolean
}

/** The declaration a line sits in: the nearest line above that opens a func, init, var or a `= {` closure. */
function enclosing(lines: string[], i: number): string | undefined {
  for (let j = i - 1; j >= 0; j--) {
    const above = lines[j]!
    if (/\b(func|init)\b[^{]*\{?\s*$|\bvar\b[^=]*\{\s*$|\blet\b[^=]*=\s*\{\s*$/.test(above)) return above
  }
  return undefined
}

/** For each line that builds a URLSession: whether it is built once (kept). */
function classify(lines: string[]): { line: number; code: string; kept: boolean }[] {
  const out: { line: number; code: string; kept: boolean }[] = []
  lines.forEach((code, i) => {
    if (!code.includes('URLSession(configuration')) return
    // A computed property builds one on every read.
    if (/\bvar\b[^=]*\{/.test(code)) return out.push({ line: i + 1, code, kept: false })
    // Kept: built on a `static let` line, in the closure a `static let` runs once, or in a
    // static factory that only `static let` lines call.
    if (/\bstatic\s+let\b/.test(code)) return out.push({ line: i + 1, code, kept: true })
    const decl = enclosing(lines, i)
    let kept = !!decl && /\bstatic\s+let\b[^=]*=\s*\{\s*$/.test(decl)
    const factory = decl?.match(/\bstatic\s+func\s+(\w+)/)?.[1]
    if (factory) {
      const calls = lines.filter((l) => l !== decl && new RegExp(`\\b${factory}\\(`).test(l))
      kept = calls.length > 0 && calls.every((l) => /\bstatic\s+let\b/.test(l))
    }
    out.push({ line: i + 1, code, kept })
  })
  return out
}

function sites(): Site[] {
  const out: Site[] = []
  for (const target of TARGETS) {
    for (const path of swiftFiles(join(root, target))) {
      for (const s of classify(codeLines(readFileSync(path, 'utf8')))) out.push({ file: relative(root, path), ...s })
    }
  }
  return out
}

describe('the phone reuses its connections to the server', () => {
  it('builds every URLSession once, or lists why one builds its own', () => {
    const found = sites()
    expect(found.length).toBeGreaterThan(0)
    const perFile = new Map<string, Site[]>()
    for (const s of found.filter((x) => !x.kept)) perFile.set(s.file, [...(perFile.get(s.file) ?? []), s])
    const unexplained: string[] = []
    for (const [file, list] of perFile) {
      const allowed = OWN_SESSION[file]?.sites ?? 0
      if (list.length > allowed) unexplained.push(...list.map((s) => `${s.file}:${s.line}: ${s.code}`))
    }
    expect(
      unexplained,
      'a URLSession built per page or per call sets up a new connection before every first read: keep it in a static let (WalnutAPI.sharedSession), or list why it must build its own',
    ).toEqual([])
  })

  it('every client of the server sends on the one shared session', () => {
    const src = readFileSync(join(root, 'Walnut/API/WalnutAPI.swift'), 'utf8')
    expect(src).toMatch(/static let sharedSession = URLSession\(configuration: DemoMode\.configured\(makeConfiguration\(\)\.keepingNoHTTPCache\(\)\)\)/)
    expect(src).toMatch(/protocolClasses\.isEmpty\s*\n?\s*\?\s*Self\.sharedSession/)
    const inbox = readFileSync(join(root, 'Walnut/API/WalnutAPIInboxItems.swift'), 'utf8')
    expect(inbox).toMatch(/suppliedSession \?\? Self\.sharedSession/)
  })

  it('lists only sessions that still exist', () => {
    const own = new Map<string, number>()
    for (const s of sites().filter((x) => !x.kept)) own.set(s.file, (own.get(s.file) ?? 0) + 1)
    for (const [file, { sites: n }] of Object.entries(OWN_SESSION)) {
      expect(own.get(file) ?? 0, `${file} is listed for ${n} session(s) of its own: change the list`).toBe(n)
    }
  })

  it('tells a session built once from one built per call', () => {
    const kept = (src: string) => classify(codeLines(src)).map((x) => x.kept)
    // Per call, a static factory a call site runs, and a computed property: each builds anew.
    expect(kept(`
struct A {
    func send() async throws {
        let session = URLSession(configuration: .default)
    }
    static func makeSession() -> URLSession {
        URLSession(configuration: .default)
    }
    func call() { _ = Self.makeSession() }
    static let kept = makeSession()
    var computed: URLSession { URLSession(configuration: .default) }
}`)).toEqual([false, false, false])
    // A static let, its closure, and a factory only static lets call: each is built once.
    expect(kept(`
enum B {
    static let one = URLSession(configuration: .default)
    static let two: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        return URLSession(configuration: config)
    }()
    static let three = makeSession()
    private static func makeSession() -> URLSession {
        return URLSession(configuration: .default)
    }
}`)).toEqual([true, true, true])
  })
})
