// One two-module cycle, held-far-a -> held-far-b -> held-far-a, whose first module's evaluation
// waits at held-far-gate.ts until the test lets it go; read through held-far-mid.ts, a module
// loaded only then (tests/setup/concurrent-held-import.test.ts).
import { fromFarB } from './held-far-b.js'
import './held-far-gate.js'

const inFlight = new Map<string, string>([['first', fromFarB()]])

export function farCount(): number {
  return inFlight.size
}
