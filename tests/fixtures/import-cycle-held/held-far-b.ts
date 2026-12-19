// One two-module cycle, held-far-a -> held-far-b -> held-far-a (tests/setup/concurrent-held-import.test.ts).
import { farCount } from './held-far-a.js'

export function fromFarB(): string {
  return 'b'
}

export function countFromFarB(): number {
  return farCount()
}
