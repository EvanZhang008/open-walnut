/**
 * What an iOS test's URLProtocol stub sets in `stopLoading()` is waited for, never read at once.
 *
 * A session hands a cancelled load's error to its completion, and calls the stub's
 * `stopLoading()` on its own thread, in either order. CI 2026-12-06:
 * `PostEraseLogTests.testADownloadStillRunningAtTheEraseIsCancelledAndCachesNothing` read the
 * error as cancelled and `SlowImageProtocol.stopped` as still false in the same instant. What
 * `startLoading()` records comes before any answer, so a read after the answer is safe; what
 * `stopLoading()` records has no such order, so an assertion reads it through a wait.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const IOS = join(__dirname, '..', '..', 'ios-native')

function swiftFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) swiftFiles(path, out)
    else if (name.endsWith('.swift')) out.push(path)
  }
  return out
}

/** The body of the function that opens at `open` (the index of its `{`). */
function body(src: string, open: number): string {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}' && --depth === 0) return src.slice(open + 1, i)
  }
  return src.slice(open + 1)
}

/** `Class.flag` for every static a URLProtocol subclass sets in its `stopLoading()`. */
function stopFlags(sources: Map<string, string>): string[] {
  const flags: string[] = []
  for (const src of sources.values()) {
    for (const cls of src.matchAll(/class\s+(\w+)\s*:\s*URLProtocol\b[^{]*\{/g)) {
      const classBody = body(src, cls.index! + cls[0].length - 1)
      const stop = classBody.match(/func\s+stopLoading\(\)\s*\{/)
      if (!stop) continue
      const stopBody = body(classBody, stop.index! + stop[0].length - 1)
      for (const set of stopBody.matchAll(/(?:Self|\b\w+)\.(\w+)\s*=[^=]/g)) flags.push(`${cls[1]}.${set[1]}`)
    }
  }
  return flags
}

/** Each `XCTAssert...(Class.flag` that reads one of `flags` at once. */
function readsAtOnce(sources: Map<string, string>, flags: string[]): string[] {
  const out: string[] = []
  for (const [file, src] of sources) {
    for (const flag of flags) {
      const [cls, name] = flag.split('.')
      for (const m of src.matchAll(new RegExp(`XCTAssert\\w*\\(\\s*!?\\s*${cls}\\.${name}\\b`, 'g'))) {
        out.push(`${file}:${src.slice(0, m.index).split('\n').length} ${m[0]}`)
      }
    }
  }
  return out
}

describe("a URLProtocol stub's stopLoading state is waited for", () => {
  it('the check finds a flag set in stopLoading and a direct read of it, and passes a wait', () => {
    const stub = new Map([['Stub.swift', [
      'final class SlowStub: URLProtocol {',
      '    static var started = false',
      '    static var stopped = false',
      '    override func startLoading() { Self.started = true }',
      '    override func stopLoading() {',
      '        cancelled = true',
      '        Self.stopped = true',
      '    }',
      '}',
      'XCTAssertTrue(SlowStub.stopped)',
      'XCTAssertTrue(SlowStub.started)',
      'let stopped = await waitFor(3) { SlowStub.stopped }',
    ].join('\n')]])
    const flags = stopFlags(stub)
    expect(flags).toEqual(['SlowStub.stopped'])
    expect(readsAtOnce(stub, flags)).toEqual(['Stub.swift:10 XCTAssertTrue(SlowStub.stopped'])
  })

  it('no test asserts a stub stopLoading state at once', () => {
    const sources = new Map<string, string>()
    for (const dir of ['WalnutTests', 'WalnutUITests']) {
      for (const file of swiftFiles(join(IOS, dir))) sources.set(relative(IOS, file), readFileSync(file, 'utf8'))
    }
    const flags = stopFlags(sources)
    expect(flags).toContain('SlowImageProtocol.stopped')
    expect(readsAtOnce(sources, flags), 'read it through a wait (waitFor { ... })').toEqual([])
  })
})
