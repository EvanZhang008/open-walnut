import { defineConfig, type Options } from 'tsup';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { writeBuildInfo } from './scripts/build-info.mjs';
import { BUNDLE_EXTERNAL, WS_ON_BUN } from './scripts/build-cli-fast.mjs';

// Bake the version in. Walking up for package.json at runtime returns '0.0.0'
// whenever the bundle lands somewhere that walk can't reach, and a host that
// reports '0.0.0' fails every plugin's engines.walnut range.
const pkgVersion = (JSON.parse(fs.readFileSync('package.json', 'utf-8')) as { version: string }).version;

const outDir = 'dist';

// Source maps (cli.js.map and web/server.js.map are about 78 MB each) cost this build about
// 1.7 GB more memory at its peak and about twice the time: measured 2026-12-18 on bun 1.4.4,
// the whole build peaked at 4.0 to 4.1 GB with them and 2.35 GB without (esbuild alone 2.8
// against 1.9 GB). WALNUT_TSUP_SOURCEMAP=0 turns them off; the production deploy does
// (scripts/dev-prod.sh), as the server it runs is the compiled file, built without a map.
export const sourcemap = process.env.WALNUT_TSUP_SOURCEMAP !== '0';

/** This config's entries (read at build time, after the config below is made). */
function buildEntries(): string[] {
  return (config as Options).entry as string[];
}

/** The map tsup writes beside an entry's bundle: src/web/server.ts -> dist/web/server.js.map
 * (esbuild's outbase is the entries' common folder, src/, as src/cli.ts sits right in it). */
export function entryMapPath(entry: string, dir = outDir): string {
  return path.join(dir, entry.replace(/^src\//, '').replace(/\.ts$/, '.js.map'));
}

/** Removes the map of each entry from `dir`: a build without maps leaves none of an older one. */
export function removeStaleEntryMaps(entries: string[], dir = outDir): void {
  for (const e of entries) fs.rmSync(path.resolve(entryMapPath(e, dir)), { force: true });
}

// dist/build-info.json: which commit this dist was built from (src/lib/build-info.ts
// reads it). Stamped from onSuccess, never at config load: a FAILED build must leave
// the old bundles with the old stamp, not credit them to the new commit. tsup calls
// onSuccess once per build after every entry and format is written (again on each
// watch rebuild). Git or disk trouble only warns; it never fails the build.
async function stampBuildInfo(): Promise<void> {
  try {
    writeBuildInfo(process.cwd(), path.resolve(outDir));
  } catch (err) {
    console.warn(`build-info: not written (${err instanceof Error ? err.message : String(err)})`);
  }
}

// dist/cli-fast.js is bun's build, not tsup's (scripts/build-cli-fast.mjs says
// why): run here so every tsup build writes it, and before the stamp, so a
// failure fails the build. tsup itself may be running on node.
function buildCliFast(): void {
  const bun = process.versions.bun ? process.execPath : 'bun';
  try {
    execFileSync(bun, ['scripts/build-cli-fast.mjs', path.resolve(outDir)], { stdio: 'inherit' });
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
    throw new Error(missing
      ? 'dist/cli-fast.js is built with bun, and there is no bun on PATH (curl -fsSL https://bun.sh/install | bash)'
      : 'dist/cli-fast.js: scripts/build-cli-fast.mjs failed (its output is above)');
  }
}

async function afterBuild(): Promise<void> {
  // An older build (clean: false) left these; the package must not ship them.
  removeStalePluginBundles();
  // A build without maps leaves no map of an older build beside its bundles (`clean: false`):
  // a map of other source misleads whoever reads it, and the two big ones are about 156 MB.
  if (!sourcemap) removeStaleEntryMaps(buildEntries());
  try {
    buildCliFast();
  } catch (err) {
    // tsup has written its bundles already: the old stamp would credit them to
    // the old commit. Without one, the build reads as the version alone.
    fs.rmSync(path.resolve(outDir, 'build-info.json'), { force: true });
    throw err;
  }
  await stampBuildInfo();
}

// Built-in plugins are NOT entries either: the host imports them as its own modules
// (src/integrations/host-modules.ts) and never reads a file of theirs. As entries each
// was a 23 MB private copy of core that nothing loaded, four of them about 92 MB of a
// 199 MB npm package (2026-11-16). dist/integrations/<id>/ keeps the manifest, icon,
// skills and web entry the build script copies there.
const integrationsDir = 'src/integrations';
function removeStalePluginBundles(): void {
  for (const d of fs.readdirSync(integrationsDir, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    for (const f of ['index.js', 'index.js.map']) fs.rmSync(path.join(outDir, 'integrations', d.name, f), { force: true });
  }
}

// Built-in actions are NOT separate entries: they load through the host bundle
// (src/actions/builtin-modules.ts), so they share its module instances. As their
// own entries each was a full copy of core, imported at every boot.

const config = defineConfig({
  entry: [
    'src/cli.ts',
    // src/cli-fast.ts is not here: afterBuild() builds it with bun.
    'src/hooks/on-stop.ts',
    'src/hooks/on-compact.ts',
    'src/web/server.ts',
    'src/session-server/index.ts',
    'src/workers/git-compaction-worker.ts',
    'src/lib/hybrid-search/embed-worker.ts',
    // dist/lib/hybrid-search/search-worker.js: the thread every read of a search runs on
    // (src/lib/hybrid-search/search-reader.ts searchWorkerEntry).
    'src/lib/hybrid-search/search-worker.ts',
    // dist/lib/sqlite.js: what a worker thread loads to open SQLite on bun
    // (sqliteModuleFile in src/lib/sqlite.ts; the plugin database worker).
    'src/lib/sqlite.ts',
  ],
  format: ['esm'],
  target: 'node22',
  outDir,
  onSuccess: afterBuild,
  define: { __WALNUT_VERSION__: JSON.stringify(pkgVersion) },
  clean: false,
  // splitting stays OFF: tried `splitting: true` (2026-08-20) hoping to make
  // the CLI boot lazily — it produced 205 chunks and made `tools call` SLOWER
  // (0.62s → 1.3s, ESM loader overhead dominates). The CLI fast path is the
  // dedicated cli-fast.ts entry instead (built by bun, see afterBuild).
  splitting: false,
  sourcemap,
  dts: false,
  // `#ws` (package.json "imports"): the npm `ws` package, never bun's own
  // WebSocket, which bun hands out for a bare `ws` import (src/lib/ws-npm.ts says
  // why that breaks the link checks). dist runs on bun, so each bundle carries
  // WS_ON_BUN, which loads the package by its path. Bundled, ws's CommonJS
  // `require`s of Node built-ins throw in an ES module; left as `#ws`, every
  // package.json a build ships with (a host server's) would need the alias too.
  esbuildPlugins: [{
    name: 'ws-on-bun',
    setup(build) {
      build.onResolve({ filter: /^#ws$/ }, () => ({ path: 'ws', namespace: 'walnut-ws' }));
      build.onLoad({ filter: /.*/, namespace: 'walnut-ws' }, () => ({ contents: WS_ON_BUN, loader: 'js', resolveDir: process.cwd() }));
    },
  }],
  // Shared with dist/cli-fast.js's build (scripts/build-cli-fast.mjs says why each is external).
  external: BUNDLE_EXTERNAL,
});

export default config;
