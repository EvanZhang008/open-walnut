/**
 * `walnut __selftest`: the compiled file checks the parts of itself that a
 * server boot does not reach on a fresh machine, without starting a server:
 * the unpacked tree, SQLite on bun, the worker threads that load code from that
 * tree by path, wait_for's matcher process (this file started again), the daemon
 * source a host without a daemon binary receives, and which optional components
 * are present, and whether the file starts from its bytecode. One JSON line per
 * check; exit 1 when any required check fails. The release rehearsal and a new
 * host run it first.
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { RUNTIME_MARKER } from './runtime-tree.js'
import { singleFile } from '../lib/single-file.js'
import { removeTreeSync } from '../utils/remove-tree.js'

type Check = { name: string; required: boolean; run: () => Promise<string> }

function expectFile(root: string, rel: string): void {
  if (!fs.existsSync(path.join(root, rel))) throw new Error(`missing ${rel}`)
}

/** With this set, bun prints one stderr line per module it loads: a cache hit or miss. */
export const BYTECODE_PROBE_ENV = 'BUN_JSC_verboseDiskCache'

/**
 * Whether a start loaded the bundle from its bytecode (scripts/build-binary.mjs).
 * bun's builtin modules always miss, so one hit is the bundle itself.
 */
export function bytecodeHit(stderr: string): boolean {
  return /^\[Disk Cache\] Cache hit for sourceCode\s*$/m.test(stderr)
}

export async function runSelftest(): Promise<number> {
  const info = singleFile()
  if (!info) throw new Error('__selftest runs only inside the compiled walnut file')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-selftest-'))
  const checks: Check[] = [
    {
      name: 'runtime-tree', required: true, run: async () => {
        for (const rel of [RUNTIME_MARKER, 'package.json', 'dist/build-info.json', 'dist/web/static/index.html', 'dist/data/skills', 'dist/integrations/local/manifest.json', 'dist/lib/sqlite.js', 'node_modules/diff/package.json', 'infra/cdk.json', 'infra/bun.lock']) expectFile(info.root, rel)
        return info.root
      },
    },
    {
      name: 'sqlite', required: true, run: async () => {
        const { default: Database, sqliteLibrary, sqliteLibraryProblem } = await import('../lib/sqlite.js')
        // On macOS the file carries its own upstream SQLite; Apple's build is the fallback that misbehaves.
        const problem = sqliteLibraryProblem()
        if (problem) throw new Error(problem)
        const db = new Database(path.join(tmp, 'check.db'))
        db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)')
        db.prepare('INSERT INTO t (v) VALUES (?)').run('caf\u00e9')
        const row = db.prepare('SELECT v FROM t').get() as { v: string } | undefined
        // backup() copies on a worker thread (an eval worker requiring bun:sqlite).
        await db.backup(path.join(tmp, 'check-copy.db'))
        db.close()
        if (row?.v !== 'caf\u00e9') throw new Error(`read back ${JSON.stringify(row)}`)
        const copy = new Database(path.join(tmp, 'check-copy.db'), { readonly: true })
        const copied = copy.prepare('SELECT v FROM t').get() as { v: string } | undefined
        copy.close()
        if (copied?.v !== 'caf\u00e9') throw new Error(`backup read back ${JSON.stringify(copied)}`)
        return `bun:sqlite, ${sqliteLibrary()}, backup off-thread`
      },
    },
    {
      // The server's terminal copy of the log is written by an eval worker (src/logging/terminal-sink.ts).
      name: 'terminal-log-writer', required: true, run: async () => {
        const { terminalWriterSelftest } = await import('../logging/terminal-sink.js')
        return terminalWriterSelftest()
      },
    },
    {
      // The spelling fixes of stored text read the search index's vocabulary on a worker thread
      // (src/lib/hybrid-search/stored-typos.ts): its own connection, over the SQLite this file loads
      // (sqliteWorker), must build an FTS5 vocabulary table there and count with it.
      name: 'search-vocabulary-worker', required: true, run: async () => {
        const { createSearchIndex } = await import('../lib/hybrid-search/index.js')
        const index = createSearchIndex({ dbPath: path.join(tmp, 'search.sqlite'), kinds: { task: { weight: 1 } } })
        try {
          for (let i = 0; i < 12; i++) index.upsert({ kind: 'task', ref: `t-${i}`, title: `permission ledger ${i}`, updatedAt: Date.now() })
          const result = await index.spellingCorrections('the permisson')
          if (!result.complete || !result.fixes.includes('permission')) throw new Error(`spelling lookup answered ${JSON.stringify(result)}`)
        } finally {
          index.close()
        }
        return 'FTS5 vocabulary counted on a worker thread'
      },
    },
    {
      // Every read of a search runs on the search worker (src/lib/hybrid-search/search-reader.ts),
      // a second entry compiled into this file: it must start, open the index and answer a search.
      name: 'search-worker', required: true, run: async () => {
        const { createSearchIndex } = await import('../lib/hybrid-search/index.js')
        const { _searchWorkersStartedForTesting } = await import('../lib/hybrid-search/search-reader.js')
        const index = createSearchIndex({ dbPath: path.join(tmp, 'search-worker.sqlite'), kinds: { task: { weight: 1 } } })
        try {
          for (let i = 0; i < 12; i++) index.upsert({ kind: 'task', ref: `t-${i}`, title: `orchard ledger ${i}`, updatedAt: Date.now() })
          index.upsert({ kind: 'task', ref: 'pick', title: 'Pear harvest crates', updatedAt: Date.now() })
          const before = _searchWorkersStartedForTesting()
          const hits = await index.searchSemantic('pear crates', { semanticDeadlineMs: 0 })
          if (hits[0]?.ref !== 'pick') throw new Error(`search answered ${JSON.stringify(hits.map((h) => h.ref))}`)
          if (_searchWorkersStartedForTesting() !== before + 1) throw new Error('the search did not run on a search worker')
        } finally {
          index.close()
        }
        return 'a keyword search answered on the search worker'
      },
    },
    {
      name: 'plugin-database-worker', required: true, run: async () => {
        const { PluginDatabaseClient } = await import('../core/plugins/plugin-storage.js')
        const client = new PluginDatabaseClient(path.join(tmp, 'plugin', 'data.db'))
        try {
          await client.exec('CREATE TABLE t (v TEXT)')
          await client.run('INSERT INTO t (v) VALUES (?)', ['x'])
          const row = await client.get<{ n: number }>('SELECT COUNT(*) AS n FROM t')
          if (row?.n !== 1) throw new Error(`count ${JSON.stringify(row)}`)
        } finally {
          await client.dispose()
        }
        return 'worker thread over dist/lib/sqlite.js'
      },
    },
    {
      name: 'text-merge-worker', required: true, run: async () => {
        const { mergeTextOffLoop } = await import('../core/offline-merge/text-merge.js')
        // Long enough to take the worker path (TEXT_MERGE_INLINE_MAX).
        const base = Array.from({ length: 2000 }, (_, i) => `line ${i}`).join('\n')
        const mac = base.replace('line 10\n', 'line 10 mac\n')
        const replica = base.replace('line 1500\n', 'line 1500 replica\n')
        const result = await mergeTextOffLoop(base, mac, replica)
        const text = result.clean ? result.text : ''
        if (!text.includes('line 10 mac') || !text.includes('line 1500 replica')) throw new Error(JSON.stringify(result).slice(0, 200))
        return 'worker thread over node_modules/diff'
      },
    },
    {
      // Its encoder is a wasm file the package reads through __dirname (DIRNAME_PACKAGES in
      // scripts/build-binary.mjs); estimateTokens would hide a miss behind its length/4 fallback.
      name: 'tokenizer', required: true, run: async () => {
        const { getTokenizer } = await import('@anthropic-ai/tokenizer')
        const tokenizer = getTokenizer()
        try {
          const count = tokenizer.encode('hello world', 'all').length
          if (count < 1) throw new Error(`encoded to ${count} tokens`)
          return `wasm encoder, ${count} tokens`
        } finally {
          tokenizer.free()
        }
      },
    },
    {
      // A daemon this file runs as tests wait_for's lines in this file started again (main.ts).
      name: 'wait-matcher', required: true, run: async () => {
        const { createMatcher } = await import('../providers/host-exec-matcher.js')
        const { spawn } = await import('node:child_process')
        const matcher = createMatcher({ command: process.execPath, args: ['--wait-matcher'] }, spawn)
        try {
          const r = await matcher.test({ source: 'ready in \\d+ ms', flags: '', cut: 'ready in \\d+ ms' }, [{ text: 'boot', cut: false }, { text: '\x1b[32mready\x1b[0m in 312 ms', cut: false }])
          if (!('hit' in r) || r.hit !== 1) throw new Error(JSON.stringify(r))
          return 'a matcher process of this file, colour codes removed'
        } finally {
          matcher.close()
        }
      },
    },
    {
      // A session history archive pass compresses in this file started again, at the lowest priority (main.ts).
      name: 'archive-worker', required: true, run: async () => {
        const { createArchiveWorker } = await import('../providers/transcript-archive-worker.js')
        const { matcherEnv } = await import('../providers/host-exec-matcher.js')
        const { spawn } = await import('node:child_process')
        let own = ''
        const worker = createArchiveWorker(() => ({ command: process.execPath, args: ['--archive-worker'], env: matcherEnv(process.env) }), spawn, { onFallback: (why) => { own = why } })
        try {
          const { size } = await worker.hashPrefix(process.execPath, 1024)
          if (own) throw new Error(own)
          if (size !== 1024) throw new Error(`read ${size} bytes`)
          return 'a helper process of this file read a file'
        } finally {
          worker.close()
        }
      },
    },
    {
      // The server's short children start on the spawn pool's thread (src/lib/spawn-off-thread.ts),
      // a Worker made from a blob: it must load in this file, and its child must answer.
      name: 'spawn-off-thread', required: true, run: async () => {
        const off = await import('../lib/spawn-off-thread.js')
        const { stdout } = await promisify(off.execFile)('/bin/sh', ['-c', 'echo off-thread'], { encoding: 'utf8', timeout: 30_000 })
        if (stdout.trim() !== 'off-thread') throw new Error(`execFile answered ${JSON.stringify(stdout)}`)
        const child = off.spawn('/bin/sh', ['-c', 'cat'], { stdio: ['pipe', 'pipe', 'ignore'] })
        // An EPIPE (the child stopped reading) must never become an uncaught exception; its exit says what happened.
        child.stdin!.on('error', () => {})
        let echoed = ''
        child.stdout!.on('data', (d: Buffer) => { echoed += d.toString() })
        const code = await new Promise<number | null>((resolve, reject) => { child.on('error', reject); child.on('close', resolve); child.stdin!.end('streamed') })
        if (code !== 0 || echoed !== 'streamed') throw new Error(`spawn answered ${code} ${JSON.stringify(echoed)}`)
        if (off.__offThreadPoolForTest.pending() !== 0) throw new Error('a call still waits on the pool')
        return 'execFile and a streamed spawn on the pool\'s thread'
      },
    },
    {
      // Not required: a file whose bytecode was rejected still works, it only starts
      // about 10x slower. The release rehearsal requires it on every target.
      name: 'bytecode', required: false, run: async () => {
        const { stderr } = await promisify(execFile)(process.execPath, ['--version'], {
          env: { ...process.env, [BYTECODE_PROBE_ENV]: '1' }, encoding: 'utf8', timeout: 60_000,
        })
        if (!bytecodeHit(stderr)) throw new Error('the bundle was parsed from source: its bytecode is missing or was rejected (slow start)')
        return 'the bundle starts from its bytecode'
      },
    },
    // Downloaded components: where each feature loads from, and one real call
    // through its own load path once installed (src/core/components/selftest.ts).
    ...(['embedding', 'images', 'audio-capture'] as const).map((name): Check => ({
      name: `component ${name}`, required: false, run: async () => {
        const { componentSelftest } = await import('../core/components/selftest.js')
        return componentSelftest(name)
      },
    })),
  ]
  let failed = 0
  for (const check of checks) {
    const started = Date.now()
    try {
      const detail = await check.run()
      console.log(JSON.stringify({ check: check.name, ok: true, ms: Date.now() - started, detail }))
    } catch (err) {
      if (check.required) failed++
      const message = err instanceof Error ? err.message : String(err)
      console.log(JSON.stringify({ check: check.name, ok: false, required: check.required, ms: Date.now() - started, error: message.slice(0, 300) }))
    }
  }
  removeTreeSync(tmp)
  return failed === 0 ? 0 : 1
}
