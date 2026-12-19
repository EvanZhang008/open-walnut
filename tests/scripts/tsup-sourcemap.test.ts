import { describe, it, expect, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

// The production deploy builds the dist without source maps (tsup.config.ts says what they
// cost: about 1.7 GB more at the build's peak), and a build without them removes the maps an
// older build left beside its bundles.
const ROOT = resolve(__dirname, '../..');

type Config = { entry: string[]; sourcemap: boolean };
async function load(env: string | undefined): Promise<{ config: Config }> {
  vi.resetModules();
  if (env === undefined) delete process.env.WALNUT_TSUP_SOURCEMAP;
  else process.env.WALNUT_TSUP_SOURCEMAP = env;
  const mod = await import('../../tsup.config.ts') as { default: Config };
  return { config: mod.default };
}

const saved = process.env.WALNUT_TSUP_SOURCEMAP;
afterEach(() => {
  if (saved === undefined) delete process.env.WALNUT_TSUP_SOURCEMAP;
  else process.env.WALNUT_TSUP_SOURCEMAP = saved;
});

describe('tsup source maps', () => {
  it('are on by default and off with WALNUT_TSUP_SOURCEMAP=0', async () => {
    expect((await load(undefined)).config.sourcemap).toBe(true);
    expect((await load('1')).config.sourcemap).toBe(true);
    expect((await load('0')).config.sourcemap).toBe(false);
  });

  it('the deploy builds without them unless WALNUT_DEVPROD_TSUP_SOURCEMAP=1', () => {
    const devProd = readFileSync(join(ROOT, 'scripts/dev-prod.sh'), 'utf8');
    expect(devProd).toMatch(/WALNUT_TSUP_SOURCEMAP="\$\{WALNUT_DEVPROD_TSUP_SOURCEMAP:-0\}"[^\n]*--bun run web:build/);
  });

  it('names the map of every entry where tsup writes it, so a build without maps removes each', async () => {
    const { config } = await load('0');
    expect(config.entry.length).toBeGreaterThan(0);
    // an entry outside src/ or not a .ts file would get a path tsup never writes: its old map would stay
    for (const e of config.entry) expect(e).toMatch(/^src\/.+\.ts$/);
    // esbuild writes each bundle under its path below the entries' common folder: src/ itself
    // only while an entry sits right in it (src/cli.ts)
    expect(config.entry.some((e) => /^src\/[^/]+\.ts$/.test(e))).toBe(true);
  });

  it('removes the old map of each entry and nothing else', async () => {
    const { config } = await load('0');
    const mod = await import('../../tsup.config.ts') as { removeStaleEntryMaps: (entries: string[], dir?: string) => void };
    const d = mkdtempSync(join(tmpdir(), 'tsup-maps-'));
    try {
      const keep = ['cli.js', 'web/server.js', 'cli-fast.js.map', 'web/static/assets/index.js.map'];
      const gone = ['cli.js.map', 'web/server.js.map', 'lib/hybrid-search/search-worker.js.map', 'hooks/on-stop.js.map'];
      for (const f of [...keep, ...gone]) { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), 'x'); }
      mod.removeStaleEntryMaps(config.entry, d);
      for (const f of gone) expect(existsSync(join(d, f)), f).toBe(false);
      for (const f of keep) expect(existsSync(join(d, f)), f).toBe(true);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it('a build without maps removes the old ones before cli-fast is built', () => {
    const config = readFileSync(join(ROOT, 'tsup.config.ts'), 'utf8');
    const after = config.slice(config.indexOf('async function afterBuild'));
    const removal = after.indexOf('removeStaleEntryMaps(buildEntries())');
    expect(removal).toBeGreaterThan(0);
    expect(removal).toBeLessThan(after.indexOf('buildCliFast()'));
  });
});
