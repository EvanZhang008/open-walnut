/**
 * Does a WKWebView in a real window keep the graphics of layers the page dropped?
 *
 * 2026-12-02 on Evan's Mac, on the build with the layer fixes: a fresh page process held 180 MB of
 * graphics, then 1480 MB eighty minutes of use later while its live layers with contents stayed
 * near 140, and an in-place reload left 1390 MB. The Mac app process mapped about 2,000 IOSurfaces
 * against 114 layers with contents. The inspector's layer tree (chat-layer-memory.ts) runs
 * headless, where macOS charges no graphics to the page, so it counts layers made but not what
 * they leave behind. This report opens a headed WebKit window (Playwright's own WKWebView app, not
 * the Mac app), makes and drops composited layers, and prints what macOS charges the page process
 * after each step: churn, a pause, a reload in place, a navigation away and back, and a simulated
 * memory warning. If the plain WKWebView keeps the graphics too, the hold is WebKit's and not the
 * Mac app's; the step that frees it is the one the Mac app can use. macOS only, report only:
 * `[held-surfaces]` lines in the macOS trial's log (.github/workflows/webkit-macos-trial.yml).
 */
import { execFileSync } from 'node:child_process';
import { expect, test, webkit, type Page } from '@playwright/test';

const run = (cmd: string, args: string[]) => { try { return execFileSync(cmd, args, { encoding: 'utf8', timeout: 60_000 }); } catch (e: any) { return String(e?.stdout ?? ''); } };

function webContentPids(): Set<string> {
  return new Set(run('ps', ['-ax', '-o', 'pid=', '-o', 'comm=']).split('\n').map((l) => l.trim().split(/\s+(.*)/))
    .filter((p) => p[1] && /WebContent/.test(p[1])).map((p) => p[0]));
}

/** footprint's own summary rows for one process, in MB: its footprint and its graphics rows. */
function charges(pid: string): { footprintMB: number; graphicsMB: number; accelMB: number; mallocMB: number } {
  const fp = run('footprint', ['-p', pid]);
  const mb = (re: RegExp) => {
    const m = fp.split('\n').find((l) => re.test(l));
    const v = m?.trim().match(/^([\d.]+)\s*(B|KB|MB|GB)/);
    if (!v) return 0;
    return Math.round(Number(v[1]) * ({ B: 1 / 1048576, KB: 1 / 1024, MB: 1, GB: 1024 } as Record<string, number>)[v[2]]);
  };
  const total = fp.match(/phys_footprint:\s*([\d.]+)\s*(KB|MB|GB)/);
  return {
    footprintMB: total ? Math.round(Number(total[1]) * ({ KB: 1 / 1024, MB: 1, GB: 1024 } as Record<string, number>)[total[2]]) : 0,
    graphicsMB: mb(/Owned physical footprint \(unmapped\) \(graphics\)/),
    accelMB: mb(/IOAccelerator \(graphics\)/),
    mallocMB: mb(/WebKit malloc/),
  };
}

function uiSurfaces(): number {
  let n = 0;
  for (const [pid, comm] of run('ps', ['-ax', '-o', 'pid=', '-o', 'comm=']).split('\n').map((l) => l.trim().split(/\s+(.*)/))) {
    if (comm && /Playwright/.test(comm) && !/Networking|GPU|WebContent/.test(comm)) n += run('footprint', ['-v', '-p', pid]).split('\n').filter((l) => /IOSurface/.test(l)).length;
  }
  return n;
}

/** Makes and drops `n` composited layers of `size` CSS px, two frames each, one at a time. */
async function churn(page: Page, n: number, size: number) {
  await page.evaluate(async ({ n, size }) => {
    const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    for (let i = 0; i < n; i++) {
      const d = document.createElement('div');
      d.style.cssText = `position:fixed;left:${i % 7}px;top:${i % 5}px;width:${size}px;height:${size}px;will-change:transform;background:hsl(${(i * 37) % 360} 60% 60%)`;
      d.textContent = `layer ${i}`;
      document.body.appendChild(d);
      await frame();
      d.remove();
      await frame();
    }
  }, { n, size });
}

const PAGE = `<!doctype html><html><body style="margin:0;font:16px sans-serif"><p>held surfaces probe</p></body></html>`;

export function heldSurfacesReport(): void {
  test('a headed WKWebView: what dropped layers leave charged to the page process', async () => {
    test.skip(process.platform !== 'darwin', 'only macOS charges the page process for its layers');
    test.setTimeout(600_000);
    const before = webContentPids();
    const browser = await webkit.launch({ headless: false });
    try {
      const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 })).newPage();
      const serve = async () => { await page.goto('about:blank'); await page.setContent(PAGE); };
      await serve();
      await page.waitForTimeout(1500);
      const mine = () => [...webContentPids()].filter((p) => !before.has(p));
      const rows: Record<string, unknown> = {};
      const step = (label: string) => {
        const pids = mine();
        const c = pids.map(charges);
        const sum = (k: 'footprintMB' | 'graphicsMB' | 'accelMB' | 'mallocMB') => c.reduce((a, x) => a + x[k], 0);
        rows[label] = { pids: pids.join(','), footprintMB: sum('footprintMB'), graphicsMB: sum('graphicsMB'), accelMB: sum('accelMB'), mallocMB: sum('mallocMB'), uiSurfaces: uiSurfaces() };
        console.log(`[held-surfaces] ${label}: ${JSON.stringify(rows[label])}`);
      };
      step('fresh page');
      // 120 layers of 1000x1000 CSS px at 2x: about 16 MB of backing each, 1.9 GB if all were kept.
      await churn(page, 120, 1000);
      await page.waitForTimeout(1500);
      step('after 120 layers made and dropped');
      await page.waitForTimeout(20_000);
      step('after a 20 s pause');
      await page.reload();
      await page.waitForTimeout(3000);
      step('after a reload in place');
      await churn(page, 60, 1000);
      await page.waitForTimeout(1500);
      step('after 60 more layers');
      await page.goto('about:blank');
      await page.waitForTimeout(3000);
      step('after navigating to about:blank');
      await serve();
      await page.waitForTimeout(1500);
      for (const name of ['org.WebKit.lowMemory', 'org.WebKit.lowMemory.begin']) run('notifyutil', ['-p', name]);
      await page.waitForTimeout(5000);
      step('after the WebKit low-memory notifications');
      run('sudo', ['-n', 'memory_pressure', '-S', '-l', 'warn']);
      await page.waitForTimeout(5000);
      step('after a simulated system memory warning');
      run('sudo', ['-n', 'memory_pressure', '-S', '-l', 'critical']);
      await page.waitForTimeout(5000);
      step('after a simulated critical memory warning');
      await page.close();
      await page.waitForTimeout(3000);
      step('after the page closed');
      expect(Object.keys(rows).length).toBeGreaterThan(5);
    } finally {
      await browser.close();
    }
  });
}
