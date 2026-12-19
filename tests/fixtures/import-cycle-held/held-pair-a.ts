// One two-module cycle, held-pair-a -> held-pair-b -> held-pair-a, whose first module's evaluation
// waits at held-pair-gate.ts until the test lets it go (tests/setup/concurrent-held-import.test.ts).
import { fromPairB } from './held-pair-b.js'
import './held-pair-gate.js'

const inFlight = new Map<string, string>([['first', fromPairB()]])

export function pairCount(): number {
  return inFlight.size
}
