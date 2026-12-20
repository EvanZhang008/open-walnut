// One two-module cycle, factory-cycle-x -> factory-cycle-m -> factory-cycle-x
// (tests/setup/concurrent-mock-import.test.ts).
import { fromX } from './factory-cycle-x.js'
import { gateKind } from './factory-cycle-gate.js'

export function fromM(): string {
  return 'm' + gateKind
}

export function xFromM(): string {
  return fromX
}
