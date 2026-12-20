// A module whose evaluation waits at held-wait-short-gate.ts until the test lets it go, imported meanwhile
// by later-user.ts: that import waits for it (tests/setup/concurrent-held-import.test.ts, the warning).
import './held-wait-short-gate.js'

export const waitValue = 1
