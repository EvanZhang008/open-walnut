// One import cycle, a -> b -> c -> a, for tests/setup/concurrent-cycle-import.test.ts.
import { fromB } from './cycle-b.js'

export function fromA(): string {
  return 'a'
}

export function walkFromA(): string {
  return fromA() + fromB()
}
