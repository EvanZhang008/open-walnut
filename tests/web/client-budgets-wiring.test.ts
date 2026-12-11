/**
 * Each of the four speed budgets (src/core/usage-watch/client-budgets.ts) is measured at its real
 * entry point, and the page reports them: a budget nobody measures would read as "met" by its
 * silence. Fails when a measure is removed, moved off its start or end, or a new budget is added
 * to the table with no measure.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { BUDGET_NAMES } from '../../src/core/usage-watch/client-budgets';

const WEB = path.resolve(__dirname, '../../web/src');
const read = (f: string) => fs.readFileSync(path.join(WEB, f), 'utf8');

/** Where each budget starts and ends, and the line that measures it there. */
const WIRING: Record<(typeof BUDGET_NAMES)[number], { file: string; has: RegExp[] }> = {
  // The keydown's own time, ended by the `input` that changed the box.
  key: { file: 'utils/input-latency-monitor.ts', has: [/clientBudgets\(\)\.start\('key', keyAt\)\.done\(\)/, /addEventListener\('input', onInput, true\)/, /if \(pendingKey === key\) pendingKey = null/, /e\.isTrusted !== true/] },
  // The Cmd+N keydown's own time, until the composer is focused and on screen.
  // (the check itself, keyboard/new-task-ready.ts, is tested in client-budgets.test.ts)
  newTask: { file: 'keyboard/KeyboardCommandsHost.tsx', has: [/clientBudgets\(\)\.until\('newTask', e\.timeStamp, newTaskComposerReady\(document\.activeElement\)\)/] },
  // The click (beginSessionOpen) to the first painted rows.
  chatOpen: { file: 'utils/session-open-latency.ts', has: [/clientBudgets\(\)\.record\('chatOpen', performance\.now\(\) - attempt\.at\)/] },
  // Enter or the click to the server's answer: started in the handler, ended after the RPC answered.
  // The click or key that moved the address to another page, until that page's box is drawn; its
  // stages (from, to, commit, filled) go on the line of a switch over the budget.
  pageSwitch: { file: 'utils/page-switch-latency.ts', has: [/clientBudgets\(\)\.until\('pageSwitch', plan\.at, readyFor\(page\), \{/, /filled: filledFor\(page\)/, /addEventListener\('pointerdown', note, true\)/, /addEventListener\('click', watch, true\)/, /addEventListener\('popstate'/] },
  // Every trusted click, from its own time: its first frame drawn, then its work settled.
  click: { file: 'utils/click-latency.ts', has: [/document\.addEventListener\('click', \(e\) => c\.onClick\(e\), true\)/, /m\.paintMs = painted - m\.t0;\n\s*deps\.record\('click', m\.paintMs\)/, /const t0 = inputPressedAt\(e, now\)/] },
  clickSettled: { file: 'utils/click-latency.ts', has: [/deps\.record\('clickSettled', settledMs\)/] },
  send: { file: 'hooks/useSessionSend.ts', has: [/clientBudgets\(\)\.start\('send', eventStart\(\)\)/, /await sendSessionMessage\([^\n]*\n\s*acked\?\.mark\('rpc'\);\n\s*(\/\/[^\n]*\n\s*)?acked\?\.done\(\)/] },
};

describe('the speed budgets are wired', () => {
  it('every budget in the table has its measure', () => {
    expect(Object.keys(WIRING).sort()).toEqual([...BUDGET_NAMES].sort());
  });

  for (const name of BUDGET_NAMES) {
    it(`${name} is measured at its start and end`, () => {
      const { file, has } = WIRING[name];
      const src = read(file);
      for (const re of has) expect(src, `${file} should match ${re}`).toMatch(re);
    });
  }

  it('both session sends (plain and interrupt) end at their answer', () => {
    const src = read('hooks/useSessionSend.ts');
    expect(src.match(/clientBudgets\(\)\.start\('send'/g)?.length).toBe(2);
    expect(src.match(/acked\?\.done\(\)/g)?.length).toBe(2);
  });

  it('the page reports them: boot starts the reporter with the logger as its sender', () => {
    expect(read('main.tsx')).toMatch(/initClickLatency\(\);/);
    expect(read('main.tsx')).toMatch(/initClientBudgets\(\(budgets, how\) => sendBrowserReport\(\{ entries: \[\], budgets: \{ \.\.\.budgets, \.\.\.browserLogIdentity\(\) \} \}, how\)\)/);
    const reporter = read('utils/client-budgets.ts');
    expect(reporter).toMatch(/setInterval\(\(\) => b\.flush\('live'\), FLUSH_MS\)/);
    expect(reporter).toMatch(/addEventListener\('pagehide', \(\) => b\.flush\('beacon'\)\)/);
    expect(reporter).toMatch(/const FLUSH_MS = 60_000/);
  });

  it('the server takes the report on both paths and logs it', () => {
    const route = fs.readFileSync(path.resolve(__dirname, '../../src/web/routes/browser-logs.ts'), 'utf8');
    expect(route.match(/writeBudgets\((data\.budgets|budgets), /g)?.length).toBe(2);
    expect(route).toMatch(/log\.browser\.info\('client budgets'/);
  });
});
