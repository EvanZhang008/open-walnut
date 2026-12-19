// One import cycle, held-a -> held-b -> held-c -> held-a, whose first module's evaluation waits at
// held-gate.ts until the test lets it go (tests/setup/concurrent-held-import.test.ts).
import { fromB } from './held-b.js'
import './held-gate.js'

/** In its temporal dead zone until this module's body runs, as engine-switch.ts's inFlight is. */
const inFlight = new Map<string, string>([['first', fromB()]])

export function inFlightCount(): number {
  return inFlight.size
}
