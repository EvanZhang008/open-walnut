// Bundles the main process and the preload into out/ (Electron loads them from there).
import { build } from 'esbuild'

// Written into the app here, so nothing in the environment it starts in can change either.
const define = Object.fromEntries(['WALNUT_APP_VERSION', 'WALNUT_APP_REPLACES'].map((k) => [`process.env.${k}`, JSON.stringify(process.env[k] ?? '')]))
const common = { bundle: true, platform: 'node', target: 'node22', format: 'cjs', external: ['electron'], logLevel: 'info' }
await build({ ...common, entryPoints: ['src/main.ts'], outfile: 'out/main.js', define })
await build({ ...common, entryPoints: ['src/preload.ts'], outfile: 'out/preload.js' })
await build({ ...common, entryPoints: ['src/quickbar-preload.ts'], outfile: 'out/quickbar-preload.js' })
// Runs in a page, here and in the old app's WebKit (src/move/page.ts).
await build({ ...common, platform: 'browser', target: ['chrome140', 'safari16'], format: 'iife', charset: 'ascii', entryPoints: ['src/move/page.ts'], outfile: 'out/move-page.js' })
