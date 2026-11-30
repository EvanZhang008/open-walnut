/**
 * A browser spec with its own fixture (a side config: cloud-host.config.ts, host-alone.config.ts, ...)
 * runs against servers that word their own machine by the platform they run on: "this Mac" on macOS,
 * "this computer" anywhere else (src/core/own-machine.ts). The shared fixture pins a Mac
 * (tests/e2e/browser/test-server.ts), side fixtures do not, and the nightly runs them on Linux.
 * So such a spec asks thisMachine() / thisMachineLabel() for those words, never a literal "this Mac",
 * unless it pins WALNUT_LEADER_PLATFORM itself.
 *
 * 2026-11-30: the nightly's "Browser specs with their own fixture" failed two cases still waiting
 * for "this Mac" (cloud-host-other-mac.spec.ts, cloud-host-silent-link.spec.ts); main's CI never
 * runs those specs, so only the nightly saw it.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { testMatchNames } from '../e2e/browser/side-config-specs';

const DIR = path.resolve(__dirname, '../e2e/browser');

/** The spec's code with its comments and test titles taken out: what is left is what it runs and asserts. */
function codeOf(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
    .replace(/\btest(?:\.(?:step|describe|skip|only|fixme))?\(\s*(['"`])(?:\\.|(?!\1)[^\\])*\1/g, 'test(');
}

/** The lines of a spec's code that hold a literal "this Mac" / "This Mac". */
function literalMacWords(text: string): string[] {
  return codeOf(text).split('\n').filter((l) => /\b[Tt]his Mac\b/.test(l)).map((l) => l.trim());
}

function sideSpecs(): { spec: string; config: string }[] {
  return fs.readdirSync(DIR)
    .filter((f) => f.endsWith('.config.ts'))
    .flatMap((config) => testMatchNames(fs.readFileSync(path.join(DIR, config), 'utf8')).map((spec) => ({ spec, config })));
}

describe('side-fixture browser specs word the machine by its platform', () => {
  it('finds the side specs (the nightly runs them)', () => {
    const names = sideSpecs().map((s) => s.spec);
    expect(names).toContain('cloud-host-other-mac.spec.ts');
    expect(names).toContain('cloud-host-silent-link.spec.ts');
  });

  it('reads a literal in code, and not one in a comment or a test title', () => {
    expect(literalMacWords("const A = 'Unpairing this Mac stops it'")).toHaveLength(1);
    expect(literalMacWords("await expect(row).toContainText('hand it to this Mac')")).toHaveLength(1);
    expect(literalMacWords("// this Mac's own record\n/* This Mac */\ntest('removes this Mac', async () => {})")).toEqual([]);
    expect(literalMacWords("await test.step('this Mac goes away', async () => {})")).toEqual([]);
    expect(literalMacWords('const url = `http://x/this`')).toEqual([]);
  });

  it('none asserts a literal "this Mac" unless it pins the platform', () => {
    const found: string[] = [];
    for (const { spec, config } of sideSpecs()) {
      const file = path.join(DIR, spec);
      if (!fs.existsSync(file)) continue;
      const text = fs.readFileSync(file, 'utf8');
      const pins = /WALNUT_LEADER_PLATFORM/.test(text) || /WALNUT_LEADER_PLATFORM/.test(fs.readFileSync(path.join(DIR, config), 'utf8'));
      if (pins) continue;
      for (const line of literalMacWords(text)) found.push(`${spec}: ${line}`);
    }
    expect(found, 'use thisMachine() / thisMachineLabel() from src/core/own-machine.ts: the nightly runs this spec on Linux').toEqual([]);
  });
});
