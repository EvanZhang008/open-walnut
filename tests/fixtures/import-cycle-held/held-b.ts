// One import cycle, held-a -> held-b -> held-c -> held-a (tests/setup/concurrent-held-import.test.ts).
import { fromC } from './held-c.js'

export function fromB(): string {
  return 'b' + fromC()
}
