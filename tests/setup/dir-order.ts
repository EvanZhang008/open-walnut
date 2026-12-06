/**
 * Every directory listing a test reads comes back in ONE fixed order that is not the usual one:
 * sorted by name, then reversed. A directory's own order belongs to the file system: it differs
 * from host to host (and from a clone to a CI runner), so a test that builds a list from a listing
 * and compares it with a literal list passes on its author's machine and fails on the runner
 * (2026-12-05: tests/web/thread-card-boxes-guard.test.ts went red on CI right after a land added
 * one file to a directory; the same two names came back the other way round). With the order
 * fixed here, such a test fails on its author's machine, where it is written, and a host's order
 * can never make it red on one host only. A test that needs an order sorts by name itself.
 *
 * Wrapped: fs.readdirSync, fs.readdir and fs.promises.readdir (names, Dirents, `recursive`, the
 * callback and promisified forms), reached by `fs`, `node:fs`, `fs/promises` and
 * `node:fs/promises`, named, default or namespace imports. Not wrapped: a listing a CHILD process
 * takes (a real server or daemon a test starts, `ls`), fs.opendir, fs.glob and fs.globSync, a native
 * glob (Bun.Glob), and a Playwright spec (it runs outside vitest). A test that undoes its own mock of
 * fs (vi.doUnmock) reads the host's order through named imports from then on.
 *
 * Product code that hands a user a listing in readdir order is a product bug the fixed order
 * shows: sort it where the list is built, never loosen the test. One debugging run opts out with
 * WALNUT_TEST_DIR_ORDER=native. This file imports nothing of the app.
 */
import { createRequire } from 'node:module'
import { vi } from 'vitest'
import { DIR_ORDER, type DirOrderKit } from './dir-order-mock.js'

const nodeRequire = createRequire(import.meta.url)
const fs = nodeRequire('node:fs') as typeof import('node:fs')
const fsp = fs.promises
const MARK = DIR_ORDER

type Entry = string | Buffer | { name: string | Buffer; parentPath?: string; path?: string }

const text = (v: unknown): string => (Buffer.isBuffer(v) ? v.toString('utf8') : String(v))
const keyOf = (e: Entry): string => {
  if (typeof e === 'string' || Buffer.isBuffer(e)) return text(e)
  return `${e.parentPath ?? e.path ?? ''}/${text(e.name)}`
}

/** By name (plain code-unit compare, never the locale's), then reversed: the order no host has by luck. */
function fixedDirOrder<T>(list: T): T {
  if (!Array.isArray(list)) return list
  const keyed = list.map((e) => [keyOf(e as Entry), e] as const)
  keyed.sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0))
  return keyed.map((k) => k[1]) as T
}

type Fn = (...args: unknown[]) => unknown

type Wrapped = DirOrderKit

/** Patches the real modules once per process; a worker that runs several files reuses the wrappers. */
function patch(): Wrapped {
  const kept = (globalThis as Record<symbol, Wrapped | undefined>)[MARK]
  if (kept) return kept
  const origSync = fs.readdirSync as unknown as Fn
  const origCb = fs.readdir as unknown as Fn
  const origPromise = fsp.readdir as unknown as Fn

  const readdirSync = ((...args: unknown[]) => fixedDirOrder(origSync.apply(fs, args))) as typeof fs.readdirSync
  const promisesReaddir = (async (...args: unknown[]) => fixedDirOrder(await origPromise.apply(fsp, args))) as typeof fsp.readdir
  const readdir = ((...args: unknown[]) => {
    const cb = args[args.length - 1]
    if (typeof cb !== 'function') return origCb.apply(fs, args)
    return origCb.apply(fs, [...args.slice(0, -1), (err: unknown, list?: unknown) => (cb as Fn)(err, err ? list : fixedDirOrder(list))])
  }) as typeof fs.readdir
  // util.promisify(fs.readdir) takes the promise form, as the original's own custom hook does.
  Object.defineProperty(readdir, Symbol.for('nodejs.util.promisify.custom'), { value: promisesReaddir })

  Object.assign(fs, { readdirSync, readdir })
  Object.assign(fsp, { readdir: promisesReaddir })
  // A named import of the module keeps the original on Node until synced.
  nodeRequire('node:module').syncBuiltinESMExports?.()
  const wrapped: Wrapped = {
    readdirSync: readdirSync as unknown as Fn, readdir: readdir as unknown as Fn, promisesReaddir: promisesReaddir as unknown as Fn,
    native: { readdirSync: origSync, readdir: origCb, promisesReaddir: origPromise },
  }
  ;(globalThis as Record<symbol, Wrapped>)[MARK] = wrapped
  return wrapped
}

function install(): void {
  const kit = patch()
  const readdirSync = kit.readdirSync, readdir = kit.readdir, promisesReaddir = kit.promisesReaddir
  for (const id of ['node:fs', 'fs']) {
    vi.doMock(id, async (importOriginal: () => Promise<Record<string, unknown>>) => {
      const actual = await importOriginal()
      return { ...actual, readdirSync, readdir, promises: fsp, default: fs }
    })
  }
  for (const id of ['node:fs/promises', 'fs/promises']) {
    vi.doMock(id, async (importOriginal: () => Promise<Record<string, unknown>>) => {
      const actual = await importOriginal()
      return { ...actual, readdir: promisesReaddir, default: fsp }
    })
  }
}

if (process.env.WALNUT_TEST_DIR_ORDER !== 'native') install()
