/**
 * Loaded by real/mac/prepare.sh under the sandbox, with the run's environment: the modules machine-server.ts imports must load
 * on this machine (a Linux install's node_modules on a Mac). Loading opens no port and starts nothing.
 */
await import('../../src/web/server.js')
await import('./machine-ops.js')
console.log('loaded')
process.exit(0)
