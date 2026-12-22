/**
 * A send that lands in a letter it did not make never reads as the caller's own
 * (core/human-inbox/joined-letter.ts; 2026-12-01: a check's sign-in ask joined another task's open
 * letter, got that letter's id back as `letterId`, and settled it as its own).
 *
 * The store's answer names every way a send lands (store.ts LetterSent: new, sameOp or joined), so
 * the type checker refuses a new return path that does not say which. This file covers the callers:
 * each file that writes letters through the store is listed with how it reads a joined letter. A new
 * writer fails here until it is decided.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');

/** `reads joined`: the file passes `joined` on to its caller (checked below). Else why a joined letter is no misreading there. */
const WRITERS: Record<string, 'reads joined' | string> = {
  'src/core/human-inbox/store.ts': 'the store itself, where `joined` is made',
  'src/core/human-inbox/letter-ops.ts': 'reads joined',
  'src/core/plugins/plugin-letters.ts': 'reads joined',
  'src/core/hosts/host-auth-alert.ts': 'Walnut\'s sign-in alert holds the letter it lands in on purpose (alert-held.ts lends) and closes it through archiveAlertLetter (store.ts), which keeps another sender\'s letter about several machines',
  'src/core/hosts/ssh-cert-expiry-alert.ts': 'reads joined',
  'src/core/hosts/local-network-alert.ts': 'Walnut\'s local network letter may join an open letter about the same block (letter-fold.ts); it holds that id for the phone only and closes through archiveAlertLetter, which keeps another sender\'s letter',
  'src/core/sessions/machine-stop.ts': 'Walnut\'s letter about a stopped machine may join an open one about it (letter-fold.ts); it keeps that id only to close it through archiveAlertLetter, which keeps another sender\'s letter',
  'src/core/battery-alert.ts': 'Walnut\'s low battery letter may join an open letter about the Mac\'s battery (letter-fold.ts); it holds that id for the phone only and closes through archiveAlertLetter, which keeps another sender\'s letter',
  'src/core/hosts/host-exec-grant.ts': 'Walnut\'s host grant ask asks no sign-in, so it joins nothing',
  'src/core/router/service.ts': 'a router\'s letter of one mail item under its op key, never a sign-in ask',
  'src/core/router/account-intake.ts': 'Walnut\'s mail-no-router letter, never a sign-in ask',
  'src/core/org/morning-report.ts': 'Walnut\'s scheduled report, never a sign-in ask',
  'src/core/usage/session-budget.ts': 'Walnut\'s budget notice, never a sign-in ask',
  'src/core/leader/switch/takeover-settle.ts': 'Walnut\'s takeover letter, never a sign-in ask',
  'src/core/offline-merge/letter.ts': 'Walnut\'s drain conflict letter, never a sign-in ask',
};

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(rel));
    else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(rel);
  }
  return out;
}
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');

describe('joined letters: every letter writer is decided', () => {
  it('every file writing through the store is listed with how it reads a joined letter', () => {
    // Any spelling of a call: a named import, `store.sendLetterOnce(`, `(await import(...)).sendLetter(`.
    const found = sources('src').filter((f) => /(?<!\w)sendLetter(Once)?\s*\(/.test(read(f).replace(/function\s+sendLetter(Once)?\s*\(/g, '')) || f === 'src/core/human-inbox/store.ts');
    expect(found.filter((f) => !(f in WRITERS)),
      'A new letter writer: pass the store\'s `joined` on to its caller, or add it to WRITERS with why a joined letter is no misreading there').toEqual([]);
    expect(found).toContain('src/core/plugins/plugin-letters.ts');
  });

  it('a writer listed as reading joined does pass it on', () => {
    // Read in code, not a comment: the store's `joined` taken out of its answer.
    for (const [f, how] of Object.entries(WRITERS)) {
      if (how === 'reads joined') expect(read(f).replace(/\/\/.*$/gm, ''), `${f} is listed as reading joined`).toMatch(/\bout\.joined\b|\{[^}]*\bjoined\b[^}]*\}\s*=\s*await\s+sendLetterOnce/);
    }
    // Every caller of the guarded send passes its answer through sentAnswer, or reads `joined` itself.
    const guarded = sources('src').filter((f) => f !== 'src/core/human-inbox/letter-ops.ts' && /\bsendLetterAsCaller(Once)?\s*\(/.test(read(f)));
    expect(guarded.length).toBeGreaterThan(0);
    for (const f of guarded) expect(read(f), `${f} sends a caller's letter: answer with sentAnswer, or read out.joined`).toMatch(/\bsentAnswer\s*\(|\bout\.joined\b/);
    // The send's answer and the op's words both say it (letter-ops.ts sentAnswer, ops/human-inbox.ts).
    expect(read('src/core/human-inbox/letter-ops.ts')).toMatch(/outcome: 'joined'/);
    expect(read('src/ops/human-inbox.ts')).toMatch(/joinedLetter/);
  });
});
