// One import cycle, a -> b -> c -> a, for tests/setup/concurrent-cycle-import.test.ts.
import { fromA } from './cycle-a.js'

export function fromC(): string {
  return 'c'
}

export function walkFromC(): string {
  return fromC() + fromA()
}
