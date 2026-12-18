/**
 * Counts the work a call does instead of timing it. A span held under a number of milliseconds
 * fails on a busy machine (tests/helpers/wall-clock-bound.ts), while what the code read is the same
 * on any machine: linear work reads about twice as much from twice the input, an accidental O(n^2)
 * (a scan of a list for each of its entries) four times.
 *
 * countReads(value) hands back `value` behind proxies that count every read of a field or an element
 * of a plain object or an array, and every entry read from a Map or a Set (get, has, iteration,
 * forEach), at any depth; `reads()` says how many there were. Only plain objects, arrays, Maps and Sets
 * are wrapped: a Date, a typed array or a class instance is handed back as it is.
 */
export interface ReadCount<T> { value: T; reads: () => number }

const plain = (v: object) => {
  if (Array.isArray(v) || v instanceof Map || v instanceof Set) return true
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

export function countReads<T>(value: T): ReadCount<T> {
  let reads = 0
  const proxies = new WeakMap<object, unknown>()
  const counted = <I extends Iterator<unknown>>(it: I): IterableIterator<unknown> => ({
    next() {
      const step = it.next()
      if (step.done) return step
      reads++
      return { done: false, value: wrap(step.value) }
    },
    [Symbol.iterator]() { return this },
  })
  const wrap = (v: unknown): unknown => {
    if (v === null || typeof v !== 'object' || !plain(v)) return v
    const known = proxies.get(v)
    if (known) return known
    const collection = v instanceof Map || v instanceof Set
    const proxy: object = new Proxy(v, {
      get(target, key) {
        reads++
        const got: unknown = Reflect.get(target, key, target)
        // A field that can never change must read as itself (a frozen object's, a Proxy invariant).
        const own = Object.getOwnPropertyDescriptor(target, key)
        if (own && !own.configurable && !own.writable) return got
        if (!collection || typeof got !== 'function') return wrap(got)
        const method = got as (...args: unknown[]) => unknown
        if (key === 'forEach') {
          return (fn: (v: unknown, k: unknown, all: unknown) => void, self?: unknown) =>
            method.call(target, (val: unknown, k: unknown) => { reads++; fn.call(self, wrap(val), wrap(k), proxy) })
        }
        return (...args: unknown[]) => {
          const out = method.apply(target, args)
          if (key === Symbol.iterator || key === 'entries' || key === 'values' || key === 'keys') return counted(out as Iterator<unknown>)
          return key === 'get' ? wrap(out) : out
        }
      },
    })
    proxies.set(v, proxy)
    return proxy
  }
  return { value: wrap(value) as T, reads: () => reads }
}

/** `samples` behind a proxy that counts each element read (`samples[i]`), for code that takes an ArrayLike. */
export function countIndexReads(samples: ArrayLike<number>): ReadCount<ArrayLike<number>> {
  let reads = 0
  const value = new Proxy(samples, {
    get(target, key) {
      if (typeof key === 'string' && key.charCodeAt(0) >= 48 && key.charCodeAt(0) <= 57) reads++
      return Reflect.get(target, key, target)
    },
  })
  return { value, reads: () => reads }
}
