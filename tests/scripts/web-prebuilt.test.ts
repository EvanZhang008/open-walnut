import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// The deploy takes a web bundle another machine built only of this exact tree, with the same bun,
// unpacked whole and only of plain files inside its folder (scripts/lib/web-prebuilt.sh); anything
// else builds as before and leaves the output folder as it was.
const ROOT = resolve(__dirname, '../..');
const LIB = join(ROOT, 'scripts/lib/web-prebuilt.sh');

let dir = '';
let repo = '';
let cache = '';
let bun = '';
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const tree = () => git('rev-parse', 'HEAD^{tree}');
const out = () => join(repo, 'dist/web/static');

/** A bundle of `files` with the given manifest, as <cache>/<name>.tgz. */
function pack(files: Record<string, string>, manifest: string | null, name = tree(), extra?: (d: string) => void) {
  const d = mkdtempSync(join(dir, 'pack-'));
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(join(d, p, '..'), { recursive: true });
    writeFileSync(join(d, p), body);
  }
  if (manifest !== null) writeFileSync(join(d, '.walnut-web-prebuilt'), manifest);
  extra?.(d);
  execFileSync('tar', ['-czf', join(cache, `${name}.tgz`), '-C', d, '.']);
  rmSync(d, { recursive: true, force: true });
}
const good = () => pack({ 'index.html': '<p>built</p>', 'assets/a.js': 'a' }, `tree ${tree()}\nbun 1.4.4\n`);

function take(env: Record<string, string> = {}) {
  const r = spawnSync('bash', ['-c', `. "${LIB}"; f=$(walnut_web_prebuilt_find "$1") && walnut_web_prebuilt_take "$f" "$1" "$2" "$3"`, '_', repo, out(), bun], {
    env: { ...process.env, WALNUT_WEB_PREBUILT_DIR: cache, ...env }, encoding: 'utf8',
  });
  return { ok: r.status === 0, out: r.stdout + r.stderr };
}
const served = () => (existsSync(join(out(), 'index.html')) ? readFileSync(join(out(), 'index.html'), 'utf8') : null);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'web-prebuilt-'));
  repo = join(dir, 'repo');
  cache = join(dir, 'cache');
  mkdirSync(join(repo, 'web'), { recursive: true });
  mkdirSync(cache);
  bun = join(dir, 'bun');
  writeFileSync(bun, '#!/bin/sh\necho 1.4.4\n');
  chmodSync(bun, 0o755);
  execFileSync('git', ['init', '-q', repo]);
  writeFileSync(join(repo, 'web', 'a.ts'), 'export const a = 1;\n');
  writeFileSync(join(repo, '.gitignore'), 'dist\nnode_modules\n');
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'base');
  // What a build here left: a prebuilt bundle replaces it whole, a refusal leaves it.
  mkdirSync(out(), { recursive: true });
  writeFileSync(join(out(), 'index.html'), '<p>old</p>');
  writeFileSync(join(out(), 'stale.js'), 'stale');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('web-prebuilt', () => {
  it('takes the bundle of this tree, replacing the output folder whole', () => {
    good();
    const r = take();
    expect(r.ok, r.out).toBe(true);
    expect(served()).toBe('<p>built</p>');
    expect(readFileSync(join(out(), 'assets/a.js'), 'utf8')).toBe('a');
    expect(existsSync(join(out(), 'stale.js'))).toBe(false);
    expect(existsSync(join(out(), '.walnut-web-prebuilt'))).toBe(false);
  });

  const BASE = 'b'.repeat(40);
  /** The bundle of this tree as what changed since BASE: this module's own maker, as the build host runs it. */
  function part(whole: Record<string, string>, base: Record<string, string>) {
    pack(base, `tree ${BASE}\nbun 1.4.4\n`, BASE);
    pack(whole, `tree ${tree()}\nbun 1.4.4\n`);
    const to = join(cache, `${tree()}.from.${BASE}.part.tgz`);
    execFileSync('bash', ['-c', `. "${LIB}"; walnut_web_part_make "$1" "$2" "$3"`, '_', join(cache, `${tree()}.tgz`), join(cache, `${BASE}.tgz`), to]);
    rmSync(join(cache, `${tree()}.tgz`));
    return to;
  }
  const WHOLE = { 'index.html': '<p>built</p>', 'assets/a.js': 'a', 'assets/kept.js': 'k'.repeat(50), 'fonts/f f.woff': 'f' };
  const OLDER = { 'index.html': '<p>older</p>', 'assets/old.js': 'o', 'assets/kept.js': 'k'.repeat(50), 'gone/x.js': 'x', 'fonts/f f.woff': 'f' };
  const all = () => execFileSync('bash', ['-c', `cd "$1" && find . | LC_ALL=C sort`, '_', out()], { encoding: 'utf8' }).trim().split('\n');

  it('takes a bundle that holds only what changed since another whole one, and gets the whole build', () => {
    const p = part(WHOLE, OLDER);
    expect(execFileSync('tar', ['-tzf', p], { encoding: 'utf8' }).trim().split('\n').sort())
      .toEqual(['./.walnut-web-files', './.walnut-web-prebuilt', './assets/a.js', './index.html']);
    const r = take();
    expect(r.ok, r.out).toBe(true);
    expect(all()).toEqual(['.', './assets', './assets/a.js', './assets/kept.js', './fonts', './fonts/f f.woff', './index.html']);
    for (const [f, body] of Object.entries(WHOLE)) expect(readFileSync(join(out(), f), 'utf8')).toBe(body);
  });

  it('builds when the base of such a part is gone, is another build, or the part holds a link', () => {
    const p = part(WHOLE, OLDER);
    pack({ ...OLDER, 'assets/kept.js': 'another' }, `tree ${BASE}\nbun 1.4.4\n`, BASE);
    let r = take();
    expect(r.ok).toBe(false);
    expect(r.out).toContain('did not make the whole build');
    expect(served()).toBe('<p>old</p>');
    expect(existsSync(join(out(), 'stale.js'))).toBe(true);
    // Both go, so the next fetch brings a whole one: a bad base kept would fail every part told from it.
    expect([existsSync(p), existsSync(join(cache, `${BASE}.tgz`))]).toEqual([false, false]);
    part(WHOLE, OLDER);
    pack({ ...OLDER }, `tree ${BASE}\nbun 1.4.4\n`, BASE, (d) => symlinkSync('/etc/hosts', join(d, 'l')));
    r = take();
    expect(r.ok).toBe(false);
    expect(r.out).toContain('not a file or folder');
    part(WHOLE, OLDER);
    rmSync(join(cache, `${BASE}.tgz`));
    expect(take().ok).toBe(false);
    expect(served()).toBe('<p>old</p>');
  });

  it('builds when there is no bundle of this tree', () => {
    pack({ 'index.html': 'x' }, `tree ${'0'.repeat(40)}\nbun 1.4.4\n`, '0'.repeat(40));
    expect(take().ok).toBe(false);
    expect(served()).toBe('<p>old</p>');
  });

  it('builds when the checkout is not its HEAD unchanged (a change, a new file)', () => {
    good();
    writeFileSync(join(repo, 'web', 'a.ts'), 'export const a = 2;\n');
    expect(take().ok).toBe(false);
    git('checkout', '-q', '--', 'web/a.ts');
    writeFileSync(join(repo, 'web', 'b.ts'), 'export const b = 1;\n');
    expect(take().ok).toBe(false);
    rmSync(join(repo, 'web', 'b.ts'));
    // an ignored file (the build's own output) does not count
    mkdirSync(join(repo, 'node_modules'), { recursive: true });
    writeFileSync(join(repo, 'node_modules', 'x.js'), '');
    expect(take().ok).toBe(true);
  });

  it('builds when the manifest names another tree, another bun, or is missing', () => {
    pack({ 'index.html': 'x' }, `tree ${'1'.repeat(40)}\nbun 1.4.4\n`);
    expect(take().ok).toBe(false);
    pack({ 'index.html': 'x' }, `tree ${tree()}\nbun 1.4.3\n`);
    const r = take();
    expect(r.ok).toBe(false);
    expect(r.out).toContain('bun 1.4.3');
    pack({ 'index.html': 'x' }, null);
    expect(take().ok).toBe(false);
    expect(served()).toBe('<p>old</p>');
  });

  it('refuses a bundle with a link, a path outside its folder, or no index.html', () => {
    pack({ 'index.html': 'x' }, `tree ${tree()}\nbun 1.4.4\n`, tree(), (d) => symlinkSync('/etc/hosts', join(d, 'hosts')));
    expect(take().ok).toBe(false);
    // a ../ entry (tar itself strips one on create, so the archive is written by hand)
    const py = [
      'import io, sys, tarfile',
      'with tarfile.open(sys.argv[1], "w:gz") as t:',
      '    for name, body in (("./.walnut-web-prebuilt", sys.argv[2]), ("./index.html", "x"), ("../evil", "x")):',
      '        b = body.encode(); i = tarfile.TarInfo(name); i.size = len(b); t.addfile(i, io.BytesIO(b))',
    ].join('\n');
    execFileSync('python3', ['-c', py, join(cache, `${tree()}.tgz`), `tree ${tree()}\nbun 1.4.4\n`]);
    const r = take();
    expect(r.ok).toBe(false);
    expect(existsSync(join(repo, 'dist/web/evil'))).toBe(false);
    pack({ 'assets/a.js': 'a' }, `tree ${tree()}\nbun 1.4.4\n`);
    expect(take().ok).toBe(false);
    expect(served()).toBe('<p>old</p>');
  });

  it('waits for a fetch still on its way (.pending), and takes the bundle once it lands', () => {
    const pend = join(cache, `${tree()}.pending`);
    writeFileSync(pend, '');
    // the fetch lands the bundle after about a second, then drops its mark
    const d = mkdtempSync(join(dir, 'late-'));
    writeFileSync(join(d, '.walnut-web-prebuilt'), `tree ${tree()}\nbun 1.4.4\n`);
    writeFileSync(join(d, 'index.html'), '<p>late</p>');
    const late = join(dir, 'late.tgz');
    execFileSync('tar', ['-czf', late, '-C', d, '.']);
    const lander = spawnSync('bash', ['-c', `(sleep 1; mv "$1" "$2"; rm -f "$3") >/dev/null 2>&1 & echo started`, '_', late, join(cache, `${tree()}.tgz`), pend], { encoding: 'utf8' });
    expect(lander.stdout).toContain('started');
    const r = take({ WALNUT_WEB_PREBUILT_POLL_SECS: '1', WALNUT_WEB_PREBUILT_WAIT: '20' });
    expect(r.ok, r.out).toBe(true);
    expect(r.out).toContain('on its way');
    expect(served()).toBe('<p>late</p>');
  });

  it('stops waiting at its limit, and never waits on a stale mark', () => {
    const pend = join(cache, `${tree()}.pending`);
    writeFileSync(pend, '');
    const r = take({ WALNUT_WEB_PREBUILT_POLL_SECS: '1', WALNUT_WEB_PREBUILT_WAIT: '2' });
    expect(r.ok).toBe(false);
    expect(r.out).toContain('did not come');
    // a mark older than its limit is not believed: no wait at all
    const old = (Date.now() - 3600_000) / 1000;
    utimesSync(pend, old, old);
    const s = take({ WALNUT_WEB_PREBUILT_POLL_SECS: '1', WALNUT_WEB_PREBUILT_WAIT: '30' });
    expect(s.out).not.toContain('on its way');
    expect(served()).toBe('<p>old</p>');
  });

  it('refuses a file that is not a tar', () => {
    writeFileSync(join(cache, `${tree()}.tgz`), 'not a tar');
    expect(take().ok).toBe(false);
    expect(served()).toBe('<p>old</p>');
  });

  it('web:build runs its vite step through scripts/web-vite-build.sh, and the deploy asks it to take a bundle', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    expect(pkg.scripts['web:build']).toContain('bash scripts/web-vite-build.sh &&');
    expect(pkg.scripts['web:build']).not.toContain('vite build');
    const devProd = readFileSync(join(ROOT, 'scripts/dev-prod.sh'), 'utf8');
    expect(devProd).toMatch(/WALNUT_WEB_PREBUILT="\$\{WALNUT_DEVPROD_WEB_PREBUILT:-1\}"[^\n]*--bun run web:build/);
  });

  it('web-vite-build.sh takes a bundle with WALNUT_WEB_PREBUILT=1 and never without it', () => {
    mkdirSync(join(repo, 'scripts/lib'), { recursive: true });
    cpSync(join(ROOT, 'scripts/web-vite-build.sh'), join(repo, 'scripts/web-vite-build.sh'));
    cpSync(LIB, join(repo, 'scripts/lib/web-prebuilt.sh'));
    // a stand-in vite: what runs when the bundle is not taken
    mkdirSync(join(repo, 'web/node_modules/.bin'), { recursive: true });
    writeFileSync(join(repo, 'web/node_modules/.bin/vite'), '#!/bin/sh\necho VITE-RAN "$@"\n');
    chmodSync(join(repo, 'web/node_modules/.bin/vite'), 0o755);
    writeFileSync(join(repo, '.gitignore'), 'dist\nnode_modules\n');
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'scripts');
    good();
    const run = (env: Record<string, string>) => spawnSync('bash', [join(repo, 'scripts/web-vite-build.sh')], {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, WALNUT_WEB_PREBUILT_DIR: cache, ...env }, encoding: 'utf8',
    });
    const plain = run({});
    expect(plain.stdout).toContain('VITE-RAN build');
    expect(served()).toBe('<p>old</p>');
    const deploy = run({ WALNUT_WEB_PREBUILT: '1' });
    expect(deploy.status, deploy.stderr).toBe(0);
    expect(deploy.stdout).not.toContain('VITE-RAN');
    expect(served()).toBe('<p>built</p>');
  });
});
