/**
 * The daemon version string is a hash of the daemon's source files, and it is
 * computed TWICE by two different languages: `scripts/build-daemon.sh` stamps it
 * into the binary, and `computeExpectedDaemonVersion()` in
 * `src/providers/daemon-version-check.ts` recomputes it at connect time to decide
 * whether a host needs a redeploy.
 *
 * Those two lists are hand-maintained (neither side can introspect a bun-compiled
 * binary or an embedded template at distribution time), so they drift. Two distinct
 * failure modes, both silent:
 *
 *  - A file in the SHELL list but not the TS list: the binary's stamp moves when
 *    that file changes, but the server computes the old expectation, so it decides
 *    the freshly built daemon is the wrong version — a redeploy loop.
 *  - A file in NEITHER list (the real 2026-09 case: `daemon-capabilities.ts`):
 *    editing it changes what every daemon advertises on `hello`, yet the version
 *    string is unchanged, so no host ever redeploys and the server gates the new
 *    capability off forever — on exactly the daemons the edit was written for.
 *
 * Ordering matters as much as membership: the hash feeds `path + NUL + content +
 * NUL` per file in list order, so the same set in a different order is a different
 * hash and the two sides never converge.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { DAEMON_SOURCE_FILES } from '../../src/providers/daemon-version-check.js'

const ROOT = path.resolve(__dirname, '../..')
const BUILD_SCRIPT = path.join(ROOT, 'scripts/build-daemon.sh')

/** The SOURCES=( … ) array from the build script, in file order. */
function shellSourceList(): string[] {
  const src = fs.readFileSync(BUILD_SCRIPT, 'utf-8')
  const block = /^SOURCES=\(([\s\S]*?)^\)/m.exec(src)
  expect(block, 'SOURCES=( … ) not found in scripts/build-daemon.sh').not.toBeNull()
  return block![1]!
    .split('\n')
    .map((l) => l.replace(/#.*$/, '').trim())
    .filter((l) => l.length > 0)
}

/**
 * The version checker's DAEMON_SOURCE_FILES, the very array the server hashes, in file order.
 * Imported, never read out of the source text: a quote scanner over the file read the apostrophe
 * in an entry's comment ("a service set's processes") as the start of a path, and every list
 * check failed with 342 made-up entries (2026-11-29).
 */
function tsSourceList(): string[] {
  return [...DAEMON_SOURCE_FILES]
}

/** The build script's algorithm, reimplemented: path + NUL + content + NUL. */
function hashFiles(rels: string[]): string {
  const hash = createHash('sha256')
  const NUL = Buffer.from([0])
  for (const rel of rels) {
    hash.update(Buffer.from(rel))
    hash.update(NUL)
    hash.update(fs.readFileSync(path.join(ROOT, rel)))
    hash.update(NUL)
  }
  return 'walnut-daemon-' + hash.digest('hex').slice(0, 12)
}

describe('daemon version hash: the two source lists agree', () => {
  it('the shell list and the TS list are identical, in the same order', () => {
    expect(tsSourceList()).toEqual(shellSourceList())
  })

  it('every listed file exists (a typo would silently hash nothing on one side)', () => {
    for (const rel of shellSourceList()) {
      expect(fs.existsSync(path.join(ROOT, rel)), `${rel} is listed but missing`).toBe(true)
    }
  })

  it('hashing either list yields the same version string', () => {
    expect(hashFiles(tsSourceList())).toBe(hashFiles(shellSourceList()))
  })

  it('computeExpectedDaemonVersion() matches the build script algorithm', async () => {
    const { computeExpectedDaemonVersion } = await import('../../src/providers/daemon-version-check.js')
    expect(computeExpectedDaemonVersion()).toBe(hashFiles(shellSourceList()))
  })

  // The specific regression this file was written for. The daemon reports the
  // capability list on `hello`, so it is part of the deploy unit's behaviour.
  it('includes daemon-capabilities.ts — editing it must move the version', () => {
    expect(shellSourceList()).toContain('src/providers/daemon-capabilities.ts')
  })

  // Anything the daemon imports belongs in the list. These are the files
  // whose absence has already caused a real "no host redeployed" incident class.
  it('includes the daemon and its shared core', () => {
    const list = shellSourceList()
    for (const rel of [
      'src/providers/daemon-standalone.ts',
      'src/providers/daemon-core.ts',
    ]) {
      expect(list, `${rel} must be hashed`).toContain(rel)
    }
  })

  // Ratchet: every module the standalone daemon imports at runtime ships inside
  // the binary, so an edit to it must move the version. fs-ls-core.ts and
  // git-diff-core.ts were missing, so a change there never redeployed a host.
  it("every relative runtime import of daemon-standalone.ts is in BOTH lists", () => {
    const standalone = fs.readFileSync(path.join(ROOT, 'src/providers/daemon-standalone.ts'), 'utf-8')
    const imports = [...standalone.matchAll(/^import\s+(?!type\b)[\s\S]*?\s+from\s+'(\.{1,2}\/[^']+)\.js'/gm)]
      .map((m) => path.posix.normalize(path.posix.join('src/providers', m[1]!)) + '.ts')
    expect(imports.length).toBeGreaterThan(10)
    const shell = shellSourceList()
    const ts = tsSourceList()
    const missing = imports.filter((rel) => !shell.includes(rel) || !ts.includes(rel))
    expect(missing, `imported by the standalone daemon but not hashed: ${missing.join(', ')}`).toEqual([])
    for (const rel of ['src/providers/fs-ls-core.ts', 'src/providers/git-diff-core.ts']) expect(shell).toContain(rel)
  })

  // Same ratchet for the ACP worker bundle (acp-worker.js), which bundles its whole import
  // tree, and the ACP daemon module, plus the codex-acp bundle copied beside them. 2026-10-30: the
  // thread restore (acp-thread-restore.ts) and the worker's redaction (src/logging/redact.ts)
  // were bundled there, and a codex-acp patch changes only the bundle's bytes: none of them
  // moved the version, so a host kept the old ACP code after a deploy.
  it('every module bundled into the ACP worker and the ACP daemon, and the codex-acp bundle, is in BOTH lists', () => {
    const bundled = new Set<string>()
    const todo = ['src/providers/acp-daemon.ts', 'src/providers/acp-worker/worker-main.ts']
    while (todo.length > 0) {
      const rel = todo.pop()!
      if (bundled.has(rel)) continue
      bundled.add(rel)
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf-8')
      for (const m of src.matchAll(/^import\s+(?!type\b)[\s\S]*?\s+from\s+'(\.{1,2}\/[^']+)\.js'/gm)) {
        todo.push(path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1]!)) + '.ts')
      }
    }
    expect(bundled).toContain('src/providers/acp-thread-restore.ts')
    expect(bundled).toContain('src/logging/redact.ts')
    bundled.add('node_modules/@agentclientprotocol/codex-acp/dist/index.js')
    const shell = shellSourceList()
    const ts = tsSourceList()
    const missing = [...bundled].filter((rel) => !shell.includes(rel) || !ts.includes(rel))
    expect(missing, `bundled into the ACP files but not hashed: ${missing.join(', ')}`).toEqual([])
  })

  // Same ratchet for daemon-service-cli.ts, which ships inside every daemon file with its
  // whole import tree. src/utils/file-lock.ts was missing, so a lock change left
  // old and new lock code running side by side on the service files.
  it('every module daemon-service-cli.ts reaches is in BOTH lists', () => {
    const bundled = new Set<string>()
    const todo = ['src/providers/daemon-service-cli.ts']
    while (todo.length > 0) {
      const rel = todo.pop()!
      if (bundled.has(rel)) continue
      bundled.add(rel)
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf-8')
      for (const m of src.matchAll(/^import\s+(?!type\b)[\s\S]*?\s+from\s+'(\.{1,2}\/[^']+)\.js'/gm)) {
        todo.push(path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1]!)) + '.ts')
      }
    }
    expect(bundled).toContain('src/utils/file-lock.ts')
    const shell = shellSourceList()
    const ts = tsSourceList()
    const missing = [...bundled].filter((rel) => !shell.includes(rel) || !ts.includes(rel))
    expect(missing, `reached by daemon-service-cli.ts but not hashed: ${missing.join(', ')}`).toEqual([])
  })

  // The whole class: every artifact build-daemon.sh writes beside the binary (each
  // `--outfile "$OUTDIR/<name>"` with its entry on the next line) ships its whole import
  // tree. 2026-11-01: a bundle took net-binary.ts (the connector download), which
  // neither list had, so a change to the download would not have moved the version.
  it('every module bundled into any daemon bundle is in BOTH lists', () => {
    const script = fs.readFileSync(BUILD_SCRIPT, 'utf-8')
    const entries = [...script.matchAll(/--outfile "\$OUTDIR\/[^"]+" \\\n\s+(src\/[^\s]+\.ts)/g)].map((m) => m[1]!)
    expect(entries).toContain('src/providers/daemon-standalone.ts')
    expect(entries).toContain('src/providers/acp-worker/worker-main.ts')
    expect(entries.length).toBeGreaterThanOrEqual(4)
    const bundled = new Set<string>()
    const todo = [...entries, 'src/providers/history-ready-worker.ts']
    while (todo.length > 0) {
      const rel = todo.pop()!
      if (bundled.has(rel)) continue
      bundled.add(rel)
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf-8')
      for (const m of src.matchAll(/^(?:import|export)\s+(?!type\b)[\s\S]*?\s+from\s+'(\.{1,2}\/[^']+)\.js'/gm)) {
        todo.push(path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1]!)) + '.ts')
      }
      // A module loaded with await import() is bundled too (2026-11-25: the CLI, reached that way,
      // and the no-answer spool it imports were never hashed, so their edits reached no host).
      // Only a runtime load (`await import`): `typeof import(...)` in a type is erased.
      for (const m of src.matchAll(/\bawait import\('(\.{1,2}\/[^']+)\.js'\)/g)) {
        todo.push(path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1]!)) + '.ts')
      }
    }
    expect(bundled).toContain('src/providers/net-binary.ts')
    expect(bundled).toContain('src/lib/no-answer-report.ts')
    const shell = shellSourceList()
    const ts = tsSourceList()
    const missing = [...bundled].filter((rel) => !shell.includes(rel) || !ts.includes(rel))
    expect(missing, `bundled into a daemon bundle but not hashed: ${missing.join(', ')}`).toEqual([])
  })
})
