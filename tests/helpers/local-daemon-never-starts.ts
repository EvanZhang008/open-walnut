/**
 * The local process manager for a test that starts a server and must start no process manager: the
 * real object, with the three calls that start one, stop one or ask who holds its dir answered still.
 *
 * A mock that wrote the whole object by hand lacked each method the server's boot came to call: the
 * boot threw "is not a function" and the file failed outside its tests (`otherServiceHolding`, then
 * `dirStart` in main CI on 2026-12-29). The real object has every method there is. Held by
 * tests/core/local-daemon-mock-guard.test.ts.
 */
type LocalDaemonModule = typeof import('../../src/providers/local-daemon.js')

const STILL: Record<string | symbol, unknown> = {
  ensureRunning: async () => {},
  stopIfIsolated: async () => {},
  otherServiceHolding: async () => null,
  port: 0,
}

export async function localDaemonNeverStarts(importOriginal: () => Promise<unknown>): Promise<LocalDaemonModule> {
  const real = await importOriginal() as LocalDaemonModule
  const localDaemon = new Proxy(real.localDaemon, {
    get(target, key) {
      if (key in STILL) return STILL[key]
      const value = Reflect.get(target, key, target) as unknown
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  return { ...real, localDaemon }
}
