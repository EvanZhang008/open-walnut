import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// dev-prod.sh skips its web/ type check only for a commit another tool already checked, and only
// while the tree it builds is that commit unchanged (scripts/lib/tsc-done.sh).
const LIB = resolve(__dirname, '../../scripts/lib/tsc-done.sh');
let dir = '';
let repo = '';
let done = '';
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const waits = (env: Record<string, string> = {}) => {
  const t0 = Date.now()
  const r = spawnSync('bash', ['-c', `. "${LIB}"; walnut_tsc_wait "$1"`, '_', repo], {
    env: { ...process.env, WALNUT_TSC_DONE_DIR: done, WALNUT_TSC_DONE_POLL_SECS: '1', ...env }, encoding: 'utf8',
  })
  return { ok: r.status === 0, out: r.stdout, ms: Date.now() - t0 }
}
const skips = () =>
  spawnSync('bash', ['-c', `. "${LIB}"; walnut_tsc_done "$1"`, '_', repo], {
    env: { ...process.env, WALNUT_TSC_DONE_DIR: done },
  }).status === 0;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'tsc-done-'));
  repo = join(dir, 'repo');
  done = join(dir, 'done');
  mkdirSync(join(repo, 'web'), { recursive: true });
  mkdirSync(done);
  execFileSync('git', ['init', '-q', repo]);
  writeFileSync(join(repo, 'web', 'a.ts'), 'export const a = 1;\n');
  writeFileSync(join(repo, '.gitignore'), 'node_modules\n');
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'base');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('tsc-done', () => {
  it('checks a commit with no record', () => {
    expect(skips()).toBe(false);
  });
  it('skips the commit a record names, with its tree unchanged (ignored files aside)', () => {
    writeFileSync(join(done, git('rev-parse', 'HEAD')), '');
    mkdirSync(join(repo, 'web', 'node_modules'), { recursive: true });
    writeFileSync(join(repo, 'web', 'node_modules', 'x.js'), '');
    expect(skips()).toBe(true);
  });
  it('checks again when web/ has a change or a new file', () => {
    writeFileSync(join(repo, 'web', 'a.ts'), 'export const a = 2;\n');
    expect(skips()).toBe(false);
    git('checkout', '-q', '--', 'web/a.ts');
    writeFileSync(join(repo, 'web', 'b.ts'), 'export const b = 1;\n');
    expect(skips()).toBe(false);
    rmSync(join(repo, 'web', 'b.ts'));
    expect(skips()).toBe(true);
  });
  it('checks a later commit', () => {
    writeFileSync(join(repo, 'web', 'c.ts'), 'export const c = 1;\n');
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'next');
    expect(skips()).toBe(false);
  });

  it('waits for a check another machine is running on that commit, and only for that', () => {
    const head = git('rev-parse', 'HEAD')
    mkdirSync(join(done, 'pending'), { recursive: true })
    // Nothing pending: no wait at all.
    expect(waits().ok).toBe(false)
    expect(waits().out).toBe('')
    // Pending, and its record comes 2 s later: the wait ends with a skip.
    writeFileSync(join(done, 'pending', head), '')
    execFileSync('bash', ['-c', `(sleep 2; : > "${join(done, head)}") > /dev/null 2>&1 &`])
    const r = waits({ WALNUT_TSC_DONE_WAIT_SECS: '20' })
    expect(r.ok).toBe(true)
    expect(r.ms).toBeGreaterThanOrEqual(1_000)
    expect(r.out).toMatch(/another machine is checking commit/)
    rmSync(join(done, head))
    // Pending with no result: the wait runs out and says so.
    const t = waits({ WALNUT_TSC_DONE_WAIT_SECS: '2' })
    expect(t.ok).toBe(false)
    expect(t.out).toMatch(/no result for .* after 2s; checking here/)
    // The mark goes (that check failed): the wait ends at once.
    execFileSync('bash', ['-c', `(sleep 4; rm -f "${join(done, 'pending', head)}") > /dev/null 2>&1 &`])
    // Ended by the mark going, as it says, not by the 20 s running out ("no result ... after 20s").
    const g = waits({ WALNUT_TSC_DONE_WAIT_SECS: '20' })
    expect(g.ok).toBe(false)
    expect(g.out).toMatch(/gave no pass/)
    expect(g.out).not.toMatch(/no result for/)
    // An old mark is not believed.
    writeFileSync(join(done, 'pending', head), '')
    expect(waits({ WALNUT_TSC_PENDING_MAX_SECS: '0' }).out).toBe('')
    rmSync(join(done, 'pending', head))
  }, 60_000)

  // One deploy: the check before the build, the build, the check after it, then the boot.
  const deploy = (env: Record<string, string> = {}, build = ':') => {
    const r = spawnSync('bash', ['-c', `set -euo pipefail; . "${LIB}"; c() { walnut_web_typecheck "$1" "$2" bun nice -n 1 || { echo STOPPED; exit 1; }; }
      c "$WHEN" "$1"; echo BUILT; ${build}; c after "$1"; echo BOOTED`, '_', repo], {
      env: { ...process.env, WALNUT_TSC_DONE_DIR: done, WALNUT_TSC_DONE_POLL_SECS: '1', WALNUT_DEVPROD_SKIP_TSC: '', WHEN: 'early', ...env }, encoding: 'utf8',
    })
    return r.stdout.split('\n').filter(Boolean).map((l) => (/skipped/.test(l) ? 'skipped' : /the build starts now/.test(l) ? 'later' : /waiting for its result/.test(l) ? 'waits' : /^Type-checking/.test(l) ? 'checks here' : /gave no pass|no result for/.test(l) ? 'no pass' : l))
  }
  const tsc = (code: number) => {
    const bin = join(repo, 'web', 'node_modules', '.bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'tsc'), `process.exit(${code})\n`, { mode: 0o755 })
  }
  it('builds while another machine checks, and boots nothing before that result', () => {
    const head = git('rev-parse', 'HEAD')
    const pend = join(done, 'pending', head)
    tsc(1)
    // Its pass comes during the build.
    writeFileSync(pend, '')
    expect(deploy({}, `: > "${join(done, head)}"`)).toEqual(['later', 'BUILT', 'skipped', 'BOOTED'])
    // Passed before the deploy began.
    expect(deploy()).toEqual(['skipped', 'BUILT', 'BOOTED'])
    rmSync(join(done, head))
    // The other check failed (its mark goes): checked here, and the failure stops the deploy.
    expect(deploy({}, `rm -f "${pend}"`)).toEqual(['later', 'BUILT', 'checks here', 'STOPPED'])
    writeFileSync(pend, '')
    expect(deploy({ WALNUT_TSC_DONE_WAIT_SECS: '1' })).toEqual(['later', 'BUILT', 'waits', 'no pass', 'checks here', 'STOPPED'])
    tsc(0)
    expect(deploy({ WALNUT_TSC_DONE_WAIT_SECS: '1' })).toEqual(['later', 'BUILT', 'waits', 'no pass', 'checks here', 'BOOTED'])
    // A build in the checkout that serves waits for the result first.
    expect(deploy({ WHEN: 'before', WALNUT_TSC_DONE_WAIT_SECS: '1' })).toEqual(['waits', 'no pass', 'checks here', 'BUILT', 'BOOTED'])
    // An edit in web/ is not that commit: never built early, though it may be gone by the time the build ends.
    const file = join(repo, 'web', 'a.ts')
    const was = readFileSync(file, 'utf8')
    writeFileSync(file, 'export const a = 3;\n')
    tsc(1)
    expect(deploy({ WALNUT_TSC_DONE_WAIT_SECS: '1' })).toEqual(['waits', 'no pass', 'checks here', 'STOPPED'])
    writeFileSync(file, was)
    // The clone moved to another commit during the build: that commit's pass says nothing of this build.
    expect(deploy({}, `git -C "${repo}" -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m moved; : > "${done}/$(git -C "${repo}" rev-parse HEAD)"`)).toEqual(['later', 'BUILT', 'STOPPED'])
    rmSync(join(done, git('rev-parse', 'HEAD')))
    // Nothing pending: checked here before the build, once.
    tsc(0)
    rmSync(pend)
    expect(deploy()).toEqual(['checks here', 'BUILT', 'BOOTED'])
    tsc(1)
    expect(deploy()).toEqual(['checks here', 'STOPPED'])
  }, 60_000)
  it('both deploy scripts read the result before the build is used', () => {
    for (const [file, use] of [['dev-prod.sh', 'Stage the build on the temp volume before ANY boot'], ['deploy-web.sh', 'swap --from "$REPO_ROOT/dist/web/static"']] as const) {
      const text = readFileSync(resolve(__dirname, '../../scripts', file), 'utf8')
      const [before, after, used] = ['web_typecheck early', '\nweb_typecheck after\n', use].map((x) => text.indexOf(x))
      expect(before, file).toBeGreaterThan(0)
      expect(after, file).toBeGreaterThan(before)
      expect(used, file).toBeGreaterThan(after)
      expect(used - after, `${file}: nothing runs between the check and the use`).toBeLessThan(200)
    }
  })
});
