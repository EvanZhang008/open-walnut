// One two-module cycle, factory-cycle-x -> factory-cycle-m -> factory-cycle-x. Its second module imports
// factory-cycle-gate.ts, whose factory mock imports this module while it is still being evaluated
// (tests/setup/concurrent-mock-import.test.ts).
import { fromM } from './factory-cycle-m.js'

export const fromX: string = 'x'

export function both(): string {
  return fromX + fromM()
}
