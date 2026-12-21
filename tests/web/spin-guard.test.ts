/**
 * Something is going on: a ring or an icon turns, and all of them turn one way.
 *
 * 2026-12-21: 24 keyframes were the same full turn under 24 names (`kanban-spin`, `fr-spin`,
 * `mic-spin`, `phone-busy-ring`, ...), and the 32 rules that turned did so at eight paces (0.6 s
 * to 1.5 s).
 *
 * The rule (web/src/styles/motion.css holds the turn):
 *   - one keyframe, `spin`, and one pace, `--spin-time`, both set there and nowhere else;
 *   - a rule that turns reads `animation: spin var(--spin-time) linear infinite`, whole.
 * A keyframe that turns from a start of its own, or on a page that may stand without motion.css,
 * is listed with why. What a turn does under Reduce
 * Motion is not held here: each rule still decides (most stop it, the loading state slows it).
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scanCss, walk, type Decl } from './css-scan';
import { WEB_SRC } from './ui-standard-scan';

const HOME = 'styles/motion.css';
const TURN = 'spin var(--spin-time) linear infinite';

/** Keyframes that turn from a start of their own, each with why it is not `spin`. */
const OWN_TURN: Record<string, string> = {
  'attachment-ring-wait': 'the upload ring rests a quarter turn back (its fill starts at twelve o\'clock), so its turn starts and ends there; it turns slowly on purpose while the connection is away',
  'unpaired-notice-spin': 'the sign-in page is drawn even when the global stylesheets did not load (main.tsx renders it alone), so motion.css may not be there: it brings the same turn at the same pace with it',
};

const rel = (f: string) => path.relative(WEB_SRC, f).split(path.sep).join('/');
const read = (): Decl[] => walk(WEB_SRC, ['.css']).sort().flatMap((f) => scanCss(rel(f), fs.readFileSync(f, 'utf8')));

const keyframeOf = (d: Decl) => d.atRules.map((a) => /^@(?:-webkit-)?keyframes\s+([\w-]+)$/.exec(a)?.[1]).find(Boolean);
const isRotate = (d: Decl) => d.prop === 'transform' && /^rotate\(\s*-?[\d.]+(?:deg|turn)?\s*\)$/.test(d.value);

/** The keyframes whose every step only rotates: a turn. */
function turns(decls: Decl[]): Map<string, Decl[]> {
  const by = new Map<string, Decl[]>();
  for (const d of decls) {
    const name = keyframeOf(d);
    if (name) by.set(name, [...(by.get(name) ?? []), d]);
  }
  return new Map([...by].filter(([, ds]) => ds.every(isRotate)));
}

/** The animation names a declaration starts (`animation`, `animation-name`). */
function names(d: Decl): string[] {
  if (d.prop !== 'animation' && d.prop !== 'animation-name') return [];
  return d.value.split(',').flatMap((one) => one.trim().split(/\s+/)).filter((w) => /^[a-zA-Z_][\w-]*$/.test(w));
}

const at = (d: Decl) => `${d.file}:${d.line} ${d.selectors.join(', ').slice(0, 90)} { ${d.prop}: ${d.value} }`;

function breaks(decls: Decl[]): string[] {
  const out: string[] = [];
  const turning = turns(decls);
  for (const [name, ds] of turning) {
    if (name === 'spin') {
      const files = [...new Set(ds.map((d) => d.file))];
      if (files.join() !== HOME) out.push(`@keyframes spin is set in ${files.join(', ')}: it lives in ${HOME} alone`);
    } else if (!(name in OWN_TURN)) {
      out.push(`${ds[0]!.file}:${ds[0]!.line} @keyframes ${name} only turns: use spin (${HOME})`);
    }
  }
  if (!turning.has('spin')) out.push(`${HOME} has no @keyframes spin`);

  for (const d of decls) {
    if (keyframeOf(d)) continue;
    if (d.prop === '--spin-time' && d.file !== HOME) out.push(`${at(d)}: the pace is set in ${HOME} alone`);
    if (!names(d).includes('spin')) continue;
    if (d.prop !== 'animation' || d.value !== TURN) out.push(`${at(d)}: a turn reads "animation: ${TURN}"`);
  }
  return out;
}

describe('everything that turns, turns one way', () => {
  const decls = read();

  it('one keyframe and one pace', () => {
    expect(decls.length).toBeGreaterThan(20000);
    expect(breaks(decls)).toEqual([]);
  });

  it('the pace is set once', () => {
    const pace = decls.filter((d) => d.prop === '--spin-time');
    expect(pace.map((d) => [d.file, d.selectors.join(), d.value, d.atRules.length])).toEqual([[HOME, ':root', '0.8s', 0]]);
    // At least the rings and icons counted on 2026-12-21 turn by it (32, less the sign-in page's).
    expect(decls.filter((d) => d.prop === 'animation' && d.value === TURN).length).toBeGreaterThanOrEqual(31);
  });

  it('the sign-in page\'s own turn keeps the family\'s pace', () => {
    const pace = decls.find((d) => d.prop === '--spin-time')!.value;
    const own = decls.filter((d) => names(d).includes('unpaired-notice-spin'));
    expect(own.map((d) => [d.file, d.prop, d.value])).toEqual([['styles/unpaired-notice.css', 'animation', `unpaired-notice-spin ${pace} linear infinite`]]);
  });

  it('each listed keyframe is still there and still a turn', () => {
    const turning = turns(decls);
    expect(Object.keys(OWN_TURN).filter((name) => !turning.has(name)), 'gone, or no longer a plain turn: take it out of OWN_TURN').toEqual([]);
    for (const why of Object.values(OWN_TURN)) expect(why.length).toBeGreaterThan(20);
  });

  it('finds a turn that goes its own way', () => {
    const css = (file: string, text: string) => scanCss(file, text);
    const home = css(HOME, ':root { --spin-time: 0.8s; }\n@keyframes spin { to { transform: rotate(360deg); } }\n.a { animation: spin var(--spin-time) linear infinite; }');
    expect(breaks(home)).toEqual([]);
    const lines = (text: string) => breaks([...home, ...css('styles/x.css', text)]).map((m) => m.replace(/ \{.*$/, '').replace(/^(\S+) .*?: /, '$1 '));
    // A second keyframe that only turns, with or without its start written out.
    expect(breaks([...home, ...css('styles/x.css', '@keyframes x-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }')])[0]).toContain('@keyframes x-spin only turns');
    expect(breaks([...home, ...css('styles/x.css', '@keyframes x-turn { 100% { transform: rotate(1turn); } }')])[0]).toContain('@keyframes x-turn only turns');
    // A keyframe that does more than turn is not this guard's.
    expect(breaks([...home, ...css('styles/x.css', '@keyframes x-pop { to { transform: rotate(360deg) scale(1.2); } }\n@keyframes x-fade { to { opacity: 0; transform: rotate(360deg); } }')])).toEqual([]);
    // A pace of its own, a curve of its own, a longhand.
    expect(lines('.b { animation: spin 1.2s linear infinite; }')).toEqual(['styles/x.css:1 .b']);
    expect(lines('.b { animation: spin var(--spin-time) ease-in-out infinite; }')).toEqual(['styles/x.css:1 .b']);
    expect(lines('.b { animation-name: spin; animation-duration: 2s; }')).toEqual(['styles/x.css:1 .b']);
    // The pace set outside its home.
    expect(lines('.b { --spin-time: 2s; }')).toEqual(['styles/x.css:1 .b']);
    // What a rule does to its turn under Reduce Motion is its own.
    expect(lines('.b { animation: spin var(--spin-time) linear infinite; }\n@media (prefers-reduced-motion: reduce) { .b { animation: none; } }')).toEqual([]);
    expect(lines('.b { animation: spin var(--spin-time) linear infinite; }\n@media (prefers-reduced-motion: reduce) { .b { animation-duration: 2.4s; } }')).toEqual([]);
    // Another animation is not this guard's.
    expect(lines('.c { animation: x-pulse 1s infinite; }')).toEqual([]);
    // The keyframe copied into a second file.
    expect(breaks([...home, ...css('styles/x.css', '@keyframes spin { to { transform: rotate(360deg); } }')])[0]).toContain('it lives in styles/motion.css alone');
  });

  it('no script starts a turn by a name or a pace of its own', () => {
    const scripts = walk(WEB_SRC, ['.ts', '.tsx']).filter((f) => !/\.test\.tsx?$/.test(f));
    const own = scripts.flatMap((f) => fs.readFileSync(f, 'utf8').split('\n')
      .map((line, i) => ({ line, i }))
      .filter(({ line }) => /animation(?:Name)?\s*:\s*['"`][^'"`]*\bspin\b/.test(line) && !line.includes(TURN))
      .map(({ line, i }) => `${rel(f)}:${i + 1} ${line.trim().slice(0, 120)}`));
    expect(own, `an inline turn reads "${TURN}" too, or better takes a class`).toEqual([]);
  });
});
