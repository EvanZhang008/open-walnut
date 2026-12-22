import fs from 'node:fs'
import path from 'node:path'
import { WALNUT_INSTALL_DIR } from '../../constants.js'
import type { BundleLabel } from '../../lib/bundle-names.js'

export interface PluginSourceTree {
  /** `<root>/src/integrations` of a source checkout, or null when none is reachable. */
  srcIntegrationsDir: string | null;
  /** Where the bundle is written, so Node's resolver walks up into a real node_modules. */
  nodeModulesRoot: string;
}

/**
 * Where an external plugin's parent-relative imports (`../../core/x.js`) should land.
 *
 * The running code is not always next to a `src/` tree: a production deploy runs a
 * STAGED copy of dist/ on the temp volume (scripts/dev-prod.sh), which has no source at
 * all. The stage carries a `.walnut-source-root` marker naming the checkout it was built
 * from, and that is the first place to look; the loader used to derive the source tree
 * from its own location, fall back to `dist/integrations` (tsup bundles everything, so
 * no `dist/core/*.js` exists) and fail every import, which read as "no valid entry point".
 * Each candidate is validated by the one thing the bundler needs from it.
 */
export function resolvePluginSourceTree(
  packageRoot: string,
  installDir: string | null = WALNUT_INSTALL_DIR,
): PluginSourceTree {
  const candidates: string[] = [];
  const committed = committedPluginSource(packageRoot);
  if (committed) candidates.push(committed);
  try {
    const marker = fs.readFileSync(path.join(packageRoot, '.walnut-source-root'), 'utf8').trim();
    if (marker) candidates.push(marker);
  } catch { /* no marker: not a staged deploy */ }
  if (installDir) candidates.push(installDir);
  candidates.push(packageRoot);
  for (const root of candidates) {
    const srcIntegrationsDir = path.join(root, 'src', 'integrations');
    try {
      if (fs.statSync(srcIntegrationsDir).isDirectory()) {
        // The bundle's npm imports resolve from where it is written. A compiled file's
        // runtime tree carries only the few packages its own code loads at runtime (no
        // chalk, no express), so a checkout's bundle goes next to that checkout's
        // node_modules: the same tree its rebased source imports come from.
        const nodeModulesRoot = root !== packageRoot && hasNodeModules(root) ? root : packageRoot;
        return { srcIntegrationsDir, nodeModulesRoot };
      }
    } catch { /* candidate has no source tree, try the next */ }
  }
  return { srcIntegrationsDir: null, nodeModulesRoot: packageRoot };
}

/** `.walnut-plugin-source`: the file naming a committed copy of the source. */
export const PLUGIN_SOURCE_MARKER = '.walnut-plugin-source';

/**
 * The committed source a deploy staged for plugins, named by a `.walnut-plugin-source`
 * marker in the package root or up to three directories above it (a compiled file's
 * runtime tree is `<stage>/runtime/<build>`). The checkout the source-root marker names
 * holds whatever is on disk there, other agents' half-written files included: on
 * 2026-10-30 a plugin check refused a deploy because the checkout's engine-switch.ts
 * imported a module not written yet, and a server restarted in that minute would have
 * loaded no external plugin. scripts/dev-prod.sh stages the deployed commit's own src/
 * with its own snapshot of the build's node_modules (never a link to the checkout's, which
 * another task may be reinstalling: 2026-11-17) and names it here.
 */
function committedPluginSource(packageRoot: string): string | null {
  let dir = packageRoot;
  for (let i = 0; i < 4; i++) {
    try {
      const named = fs.readFileSync(path.join(dir, PLUGIN_SOURCE_MARKER), 'utf8').trim();
      if (named && path.isAbsolute(named)) return named;
    } catch { /* no marker at this level */ }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/**
 * The folders a plugin bundle's `// <path>` lines name by what they are, not where they are:
 * Walnut's source and its packages lie in the deploy's own folder, another one at each deploy, and
 * the bundler names a file by its path from the working directory. The bundle's bytes must follow
 * the source alone (lib/bundle-names.ts).
 */
export function pluginBundleLabels(tree: PluginSourceTree, pluginDir: string): BundleLabel[] {
  // A deploy's node_modules is a folder of links, one per package, into a shared copy of the install (scripts/dev-prod.sh).
  let shared = ''
  try { shared = fs.readFileSync(path.join(tree.nodeModulesRoot, '.walnut-plugin-deps'), 'utf8').trim() } catch { /* its packages are its own */ }
  return [
    { dir: pluginDir, label: `plugin/${path.basename(pluginDir)}` },
    ...(tree.srcIntegrationsDir ? [{ dir: path.resolve(tree.srcIntegrationsDir, '..', '..'), label: 'walnut' }] : []),
    ...[tree.nodeModulesRoot, ...(path.isAbsolute(shared) ? [shared] : [])].map((root) => ({ dir: path.join(root, 'node_modules'), label: 'node_modules' })),
  ]
}

function hasNodeModules(root: string): boolean {
  try { return fs.statSync(path.join(root, 'node_modules')).isDirectory() } catch { return false }
}
