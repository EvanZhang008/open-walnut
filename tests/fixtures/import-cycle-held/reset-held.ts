// Each evaluation of this module waits for the next turn the test hands out on globalThis, which
// outlives vi.resetModules (tests/setup/held-import-reset.test.ts).
type Turn = { reached: () => void; opened: Promise<void> }
const turn = (globalThis as { __resetHeldTurns?: Turn[] }).__resetHeldTurns?.shift()
turn?.reached()
await turn?.opened

export const evaluated = 'yes'
