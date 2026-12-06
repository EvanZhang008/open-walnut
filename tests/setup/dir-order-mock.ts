/**
 * A test that mocks `fs` itself still gets the fixed listing order where its mock calls through
 * (tests/setup/dir-order.ts). On bun the real module's named exports are its own native functions,
 * so a factory that spreads `await importOriginal()` (or `vi.importActual('node:fs')`) hands the test
 * the host's own order, and the test's mock replaces the one dir-order.ts registered. bun-compat.ts
 * wraps every vi.mock call on bun (one wrapper, so the call-site frame vitest looks for stays one
 * frame deep) and routes through here: a mock factory's result, and what importActual returns, has
 * every readdir function that is still the native one swapped for the fixed-order one. A function a
 * test wrote itself (a stub, a spy) is left alone. This file runs nothing and imports nothing of
 * the app; it does nothing until dir-order.ts has patched the modules.
 */

/** Where dir-order.ts keeps its wrappers and the native functions they wrap. */
export const DIR_ORDER = Symbol.for('walnut.test.dirOrder')

type Fn = (...args: unknown[]) => unknown
export interface DirOrderKit {
  readdirSync: Fn
  readdir: Fn
  promisesReaddir: Fn
  native: { readdirSync: Fn; readdir: Fn; promisesReaddir: Fn }
}

const kit = (): DirOrderKit | undefined => (globalThis as Record<symbol, DirOrderKit | undefined>)[DIR_ORDER]
const FS_IDS = new Set(['node:fs', 'fs'])
const FSP_IDS = new Set(['node:fs/promises', 'fs/promises'])

/** The mocked module with each native readdir function swapped for the fixed-order one (a copy when it changes). */
function retarget(id: string, mod: unknown): unknown {
  const k = kit()
  if (!k || !mod || typeof mod !== 'object') return mod
  const isFs = FS_IDS.has(id)
  const swapPromises = (o: Record<string, unknown>): Record<string, unknown> =>
    o.readdir === k.native.promisesReaddir ? { ...o, readdir: k.promisesReaddir } : o
  const swap = (o: Record<string, unknown>): Record<string, unknown> => {
    if (!isFs) return swapPromises(o)
    let next = o
    const set = (key: string, value: unknown) => { if (next === o) next = { ...o }; next[key] = value }
    if (o.readdirSync === k.native.readdirSync) set('readdirSync', k.readdirSync)
    if (o.readdir === k.native.readdir) set('readdir', k.readdir)
    const p = o.promises as Record<string, unknown> | undefined
    if (p && typeof p === 'object' && swapPromises(p) !== p) set('promises', swapPromises(p))
    return next
  }
  const out = swap(mod as Record<string, unknown>)
  const d = out.default as Record<string, unknown> | undefined
  if (d && typeof d === 'object' && swap(d) !== d) return { ...out, default: swap(d) }
  return out
}

/** The arguments of a vi.mock / vi.doMock call, its factory (if any) wrapped when it mocks an fs module. */
export function keepFixedOrderInMock(args: unknown[]): unknown[] {
  const [id, factory] = args
  if (typeof id !== 'string' || typeof factory !== 'function' || !(FS_IDS.has(id) || FSP_IDS.has(id))) return args
  const wrapped = async (...a: unknown[]) => retarget(id, await (factory as Fn)(...a))
  return [id, wrapped, ...args.slice(2)]
}

/** What vi.importActual('fs' | 'node:fs' | ...) resolved to, with the same swap. */
export function keepFixedOrderInActual(id: unknown, actual: unknown): unknown {
  if (typeof id !== 'string' || !(FS_IDS.has(id) || FSP_IDS.has(id))) return actual
  return Promise.resolve(actual).then((mod) => retarget(id, mod))
}
