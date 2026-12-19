// Replaced by a factory mock that waits (tests/setup/concurrent-held-import.test.ts): it holds the
// evaluation of held-a.ts, its importer, as a slow transform or a long chain of imports does.
export const heldGate = 'open'
