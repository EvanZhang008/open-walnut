/**
 * How much compositing memory a long session chat costs in macOS WebKit, and which layers hold it.
 *
 * 2026-12-01: the Mac app's page held 1 GB of graphics as soon as a fresh page process drew Home
 * with three long session columns (about 200 tiles of 4 MB, 800 layers), and 2.9 GB after a
 * reload in the same process. That is several times what the visible area plus WebKit's tile
 * margins should cost. Linux WebKit composites a chat differently (it does not scroll overflow on
 * its own layers), so only macOS WebKit can say which layers hold the memory; this spec runs on
 * GitHub's macOS runners (.github/workflows/webkit-macos-trial.yml) and prints, through the Web
 * Inspector's LayerTree domain, every composited layer: its size, backing memory, the reasons
 * WebKit composites it and the element it belongs to. Report only for now: it fails only when the
 * inspector cannot be read, and its numbers name the layers a fix must reach. It rides
 * code-block-hscroll-overlap.webkit.spec.ts, a spec the macOS trial already runs (the trial's
 * workflow stays as it is), and prints its report as `[chat-layers]` lines in the run's log.
 *
 * Harness: mock-session-harness.ts (mocked history, captured WebSocket; no daemon, no CLI).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { MOCK_SESSION_ID, mockSession } from './mock-session-harness';

const TURNS = 40;

/** A reply as Evan's agents write them: prose, a fenced block wider than the column and a wide table. */
function longReply(n: number): string {
  const line = (i: number) => `const row_${n}_${i} = compute(${Array.from({ length: 10 }, (_, k) => `"value-${n}-${i}-${k}"`).join(', ')}); // wider than the column`;
  const code = Array.from({ length: 24 }, (_, i) => line(i)).join('\n');
  const cols = Array.from({ length: 9 }, (_, k) => `Column ${k} heading`);
  const rows = Array.from({ length: 8 }, (_, r) => `| ${cols.map((_, k) => `cell ${n}.${r}.${k} text`).join(' | ')} |`).join('\n');
  return `Reply ${n}: what changed in part ${n} and why.\n\n\`\`\`ts\n${code}\n\`\`\`\n\n| ${cols.join(' | ')} |\n|${' --- |'.repeat(cols.length)}\n${rows}\n\nEnd ${n}.`;
}
const at = (i: number) => new Date(1700000000000 + i * 60_000).toISOString();

interface LayerRow { mem: number; w: number; h: number; reasons: string; node: string }

type Session = { send(method: string, params?: unknown): Promise<any> };
function inspector(page: Page): Session {
  return (page as any)._connection.toImpl(page).delegate._session as Session;
}

async function layerRows(page: Page): Promise<LayerRow[]> {
  const s = inspector(page);
  await s.send('LayerTree.enable').catch(() => {});
  const doc = await s.send('DOM.getDocument');
  const { layers } = await s.send('LayerTree.layersForNode', { nodeId: doc.root.nodeId });
  const rows: LayerRow[] = [];
  for (const l of layers as any[]) {
    const reasons = Object.keys((await s.send('LayerTree.reasonsForCompositingLayer', { layerId: l.layerId }).catch(() => ({}))).compositingReasons ?? {}).join('+') || '?';
    let node = l.pseudoElement ? `::${l.pseudoElement}` : '';
    try {
      const o = await s.send('DOM.resolveNode', { nodeId: l.nodeId });
      const c = await s.send('Runtime.callFunctionOn', { objectId: o.object.objectId, returnByValue: true,
        functionDeclaration: 'function(){return (this.tagName||"#")+"."+String(this.className||"").trim().split(/\\s+/).slice(0,2).join(".")}' });
      node = `${c.result.value}${node}`;
    } catch { /* a node gone */ }
    rows.push({ mem: l.memory ?? 0, w: Math.round(l.bounds.width), h: Math.round(l.bounds.height), reasons, node });
  }
  return rows;
}

const MB = (b: number) => Math.round(b / 104857.6) / 10;

async function report(page: Page, label: string, out: Record<string, unknown>) {
  const rows = await layerRows(page);
  const total = rows.reduce((a, r) => a + r.mem, 0);
  const byReason: Record<string, { n: number; mb: number }> = {};
  for (const r of rows) { const k = r.reasons; byReason[k] ??= { n: 0, mb: 0 }; byReason[k].n++; byReason[k].mb += MB(r.mem); }
  const top = [...rows].sort((a, b) => b.mem - a.mem).slice(0, 15).map((r) => `${MB(r.mem)} MB ${r.w}x${r.h} ${r.reasons} ${r.node}`);
  const entry = { layers: rows.length, totalMB: MB(total), byReason, top };
  out[label] = entry;
  console.log(`[chat-layers] ${label}: ${rows.length} layers, ${MB(total)} MB\n  ${top.join('\n  ')}\n  by reason ${JSON.stringify(byReason)}`);
}

/** Registers the report in the spec that calls it (a WebKit spec, at a Retina scale). */
export function chatLayerMemoryReport(): void {
  test.describe('chat layer memory report', () => {
    test.use({ deviceScaleFactor: 2 });
    test('a long session chat: its composited layers and their memory', async ({ page, browserName }) => {
  test.setTimeout(300_000);
  expect(browserName).toBe('webkit');
  const msgs: unknown[] = [];
  for (let i = 0; i < TURNS; i++) {
    msgs.push({ role: 'user', text: `Question ${i}: look at part ${i}.`, msgId: `u-${i}`, timestamp: at(i * 2) });
    msgs.push({ role: 'assistant', text: longReply(i), msgId: `a-${i}`, timestamp: at(i * 2 + 1) });
  }
  await mockSession(page, msgs, 'idle');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/sessions?id=${MOCK_SESSION_ID}`);
  const hist = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"] .session-history`);
  await hist.waitFor({ timeout: 60_000 });
  await page.getByText(`End ${TURNS - 1}.`).waitFor({ timeout: 60_000 });
  await page.waitForTimeout(2000);
  const out: Record<string, unknown> = {
    geometry: await hist.evaluate((el) => ({ clientWidth: el.clientWidth, clientHeight: el.clientHeight, scrollHeight: el.scrollHeight })),
  };
  await report(page, 'at the end', out);
  // Read back up through the history and return, as a reader does.
  for (let k = 0; k < 30; k++) { await hist.evaluate((el) => { el.scrollTop -= 800; }); await page.waitForTimeout(100); }
  await page.waitForTimeout(1500);
  await report(page, 'scrolled to the top', out);
  for (let k = 0; k < 60; k++) { await hist.evaluate((el) => { el.scrollTop += 800; }); await page.waitForTimeout(100); }
  await page.waitForTimeout(1500);
  await report(page, 'back at the end', out);
  // The glass edges experiment (chat_glass_edges): the panel class it sets.
  await page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`).evaluate((el) => el.classList.add('is-glass-chat'));
  await page.waitForTimeout(1500);
  await report(page, 'glass edges on', out);
  // Working task links, as agents cite tasks: each breathes (working-pulse.css).
  await page.evaluate(() => {
    for (const [i, r] of Array.from(document.querySelectorAll('.session-msg')).entries()) {
      const a = document.createElement('a');
      a.className = 'task-link'; a.dataset.userState = 'working'; a.href = '#'; a.textContent = ` task ${i} `;
      (r.querySelector('p') ?? r).appendChild(a);
    }
  });
  await page.waitForTimeout(1500);
  await report(page, 'with working task links', out);
  const file = path.join('test-results', 'chat-layer-memory.json');
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(out, null, 2));
  expect(Object.keys(out).length).toBeGreaterThan(4);
});
  });
}
