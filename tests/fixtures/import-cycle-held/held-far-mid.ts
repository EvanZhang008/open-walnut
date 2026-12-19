// A module outside the cycle, first loaded by a function's import() while held-far-a.ts is still
// being evaluated: it is evaluated itself when it imports that module (tests/setup/concurrent-held-import.test.ts).
export { farCount } from './held-far-a.js'
