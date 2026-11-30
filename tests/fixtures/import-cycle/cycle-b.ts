// One import cycle, a -> b -> c -> a, for tests/setup/concurrent-cycle-import.test.ts.
import { fromC } from './cycle-c.js'

export function fromB(): string {
  return 'b' + fromC()
}
