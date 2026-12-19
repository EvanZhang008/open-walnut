// One import cycle, held-a -> held-b -> held-c -> held-a (tests/setup/concurrent-held-import.test.ts).
import { inFlightCount } from './held-a.js'

export function fromC(): string {
  return 'c'
}

export function countFromC(): number {
  return inFlightCount()
}
