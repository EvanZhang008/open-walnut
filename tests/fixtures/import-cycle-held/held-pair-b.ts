// One two-module cycle, held-pair-a -> held-pair-b -> held-pair-a (tests/setup/concurrent-held-import.test.ts).
import { pairCount } from './held-pair-a.js'

export function fromPairB(): string {
  return 'b'
}

export function countFromPairB(): number {
  return pairCount()
}
