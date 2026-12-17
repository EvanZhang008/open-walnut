/**
 * A Working task's status glyph breathes, and stops under reduced motion (2026-11-21, the user: a
 * working task should blink). One stylesheet, web/src/styles/working-pulse.css, owns the motion for
 * every working glyph; no other stylesheet animates one of them on its own.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
// @ts-expect-error a plain script, with no types of its own
import { breathApng } from '../../scripts/task-link-breath-apng.mjs';

const ROOT = path.resolve(__dirname, '../..');
const WEB = path.join(ROOT, 'web/src');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const PULSE = read('web/src/styles/working-pulse.css').replace(/\/\*[\s\S]*?\*\//g, '');

/** The working glyphs and the source that gives each its class or attribute. */
const GLYPHS: Array<{ selector: string; source: string; mark: RegExp }> = [
  { selector: '.task-phase-icon-btn.task-circle-running', source: 'web/src/utils/session-status.ts', mark: /'task-circle-running'/ },
  { selector: '.task-quick-phase-btn.task-circle-running', source: 'web/src/components/sessions/TaskQuickActions.tsx', mark: /task-quick-phase-btn \$\{taskCircleClass/ },
  { selector: '.ask-walnut-drawer-dot.task-circle-running', source: 'web/src/components/chat/AskWalnutDrawerItem.tsx', mark: /running: 'task-circle-running'/ },
  { selector: '.org-state-dot.org-state-working', source: 'web/src/components/org/OrgAvatar.tsx', mark: /org-state-/ },
  { selector: '.session-taskbar-card[data-running] .session-taskbar-dot', source: 'web/src/components/sessions/SessionTaskbar.tsx', mark: /data-running/ },
  { selector: '.task-working-pulse', source: 'web/src/components/org/ThreadTaskChips.tsx', mark: /task-working-pulse/ },
];

function block(css: string, start: number): string {
  let depth = 0;
  for (let i = css.indexOf('{', start); i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) return css.slice(start, i + 1);
  }
  throw new Error('unbalanced braces');
}

/** An animated PNG's frames, read chunk by chunk: each one's length, size and the distinct gray and alpha values it holds (8 bit gray with alpha). */
function readApng(png: Buffer): { width: number; height: number; plays: number; frames: Array<{ ms: number; width: number; height: number; blend: number; grays: number[]; alphas: number[] }> } {
  const out = { width: 0, height: 0, plays: -1, frames: [] as Array<{ ms: number; width: number; height: number; blend: number; grays: number[]; alphas: number[] }> };
  const pixels = (data: Buffer, frame: (typeof out.frames)[number]) => {
    const raw = zlib.inflateSync(data);
    const row = 1 + 2 * frame.width;
    expect(raw.length, 'gray and alpha, one byte each').toBe(row * frame.height);
    const grays = new Set<number>();
    const alphas = new Set<number>();
    for (let i = 0; i < raw.length; i++) {
      const x = i % row;
      if (x === 0) expect(raw[i], 'no row filter').toBe(0);
      else (x % 2 === 1 ? grays : alphas).add(raw[i]);
    }
    frame.grays = [...grays];
    frame.alphas = [...alphas];
  };
  expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    const type = png.toString('ascii', at + 4, at + 8);
    const data = png.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      out.width = data.readUInt32BE(0);
      out.height = data.readUInt32BE(4);
      expect([data[8], data[9]], '8 bit gray with alpha').toEqual([8, 4]);
    }
    if (type === 'acTL') out.plays = data.readUInt32BE(4);
    if (type === 'fcTL') out.frames.push({ ms: data.readUInt16BE(20) * 1000 / data.readUInt16BE(22), width: data.readUInt32BE(4), height: data.readUInt32BE(8), blend: data[25], grays: [], alphas: [] });
    if (type === 'IDAT') pixels(data, out.frames[out.frames.length - 1]);
    if (type === 'fdAT') pixels(data.subarray(4), out.frames[out.frames.length - 1]);
    at += 12 + length;
  }
  return out;
}

const media = PULSE.indexOf('@media (prefers-reduced-motion: reduce)');
const MOTION = PULSE.slice(0, media);
const REDUCED = block(PULSE, media);

describe('a Working task glyph breathes', () => {
  it.each(GLYPHS)('$selector pulses its opacity', ({ selector }) => {
    const rule = MOTION.match(/([^{}]+)\{([^{}]*animation:[^{}]*)\}/);
    expect(rule, 'the working rule').toBeTruthy();
    expect(rule![1].split(',').map((s) => s.trim())).toContain(selector);
    const name = rule![2].match(/animation:\s*([\w-]+)[^;]*infinite/)?.[1];
    expect(name).toBe('task-working-pulse');
    const frames = block(PULSE, PULSE.indexOf(`@keyframes ${name}`));
    const props = [...frames.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]);
    expect(new Set(props)).toEqual(new Set(['opacity']));
  });

  // A task link's dot sits in a message's text. An opacity animation there is a macOS WebKit layer
  // that the message's code blocks overlap, made and dropped each time the task starts or stops
  // working (2026-12-02, chat-layer-memory.ts); an animation of its color is the main thread at
  // work for every step of every dot (2026-12-16, working-dots-idle.spec.ts). So no animation at
  // all: the dot keeps its color and an image that breathes masks it, as its mask box image. A
  // mask layer (mask, -webkit-mask) is clipped to the dot's round edge a second time in both
  // engines and draws its rim lighter; the box image is not.
  describe("a task link's dot", () => {
    const sel = "a.task-link[data-user-state='working']::before";
    const rulesOf = (css: string) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].split(',').map((x) => x.trim()).includes(sel));

    it('is drawn by no animation, transition or property that makes it a layer or works the main thread', () => {
      expect(read('web/src/styles/globals.css')).toMatch(/a\.task-link\[data-user-state\]::before/);
      const rules = rulesOf(MOTION);
      expect(rules, 'the task link dot rule').toHaveLength(1);
      const props = [...rules[0][2].matchAll(/(?:^|;)\s*([a-z-]+)\s*:/g)].map((m) => m[1]);
      expect(new Set(props)).toEqual(new Set(['-webkit-mask-box-image']));
      // And no other stylesheet gives it one.
      const others: string[] = [];
      const walk = (dir: string) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, e.name);
          if (e.isDirectory()) walk(full);
          else if (e.name.endsWith('.css')) others.push(full);
        }
      };
      walk(WEB);
      const moving: string[] = [];
      for (const file of others) {
        const css = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
          if (!/a\.task-link\b[^,{]*::before/.test(m[1])) continue;
          if (/(?:^|;)\s*(animation(-[a-z-]+)?|transition(-[a-z-]+)?|opacity|transform|filter|will-change|(-webkit-)?mask(-(?!box-image)[a-z-]+)?)\s*:(?!\s*none\b)/.test(m[2])) moving.push(`${path.relative(ROOT, file)}: ${m[1].trim()}`);
        }
      }
      expect(moving, 'a task link dot moves only by its mask box image').toEqual([]);
    });

    it('is masked by an image whose alpha is the breath: full, down to 55% in 16 steps over a second, and back, without end', () => {
      const rule = rulesOf(MOTION)[0][2];
      // No slices, stretched: the whole image is the middle piece, drawn over the whole dot.
      const uri = rule.match(/-webkit-mask-box-image:\s*url\("data:image\/png;base64,([A-Za-z0-9+/=]+)"\) 0 stretch;/);
      expect(uri, 'the image is in the stylesheet itself: no request, no frame without it').toBeTruthy();
      const image = readApng(Buffer.from(uri![1], 'base64'));
      expect(image.plays, 'plays without end').toBe(0);
      // 32 steps, 2 s in all, as the keyframes' steps(16) drew each half. Each frame's time is a whole
      // number of milliseconds (63 and 62 in turn): Chromium reads a PNG frame's time in whole
      // milliseconds, so frames of 62.5 ms played as 62 and the breath took 1.984 s.
      const ms = image.frames.map((fr) => fr.ms);
      expect(ms).toEqual(Array.from({ length: 32 }, (_, i) => (i % 2 ? 62 : 63)));
      expect(ms.reduce((a, b) => a + b, 0), 'a breath takes 2 s').toBe(2000);
      const down = Array.from({ length: 16 }, (_, k) => Math.round((1 - 0.45 * k / 16) * 255));
      const up = Array.from({ length: 16 }, (_, k) => Math.round((0.55 + 0.45 * k / 16) * 255));
      expect(image.frames.map((fr) => fr.alphas)).toEqual([...down, ...up].map((alpha) => [alpha]));
      // White in every frame: the dot's color is its stylesheet's, never the image's.
      for (const fr of image.frames) expect(fr.grays).toEqual([255]);
      // Each frame replaces the one before over the whole image.
      for (const fr of image.frames) expect([fr.width, fr.height, fr.blend]).toEqual([image.width, image.height, 0]);
      // The script that prints it (scripts/task-link-breath-apng.mjs) prints this image, frame for frame.
      expect(readApng(breathApng())).toEqual(image);
    });

    it('holds still under reduced motion', () => {
      const rules = rulesOf(REDUCED);
      expect(rules).toHaveLength(1);
      expect(rules[0][2].replace(/\s+/g, ' ').trim()).toBe('-webkit-mask-box-image: none;');
    });
  });

  it.each(GLYPHS)('$selector is still under reduced motion', ({ selector }) => {
    const rule = REDUCED.match(/\{\s*([^{}]+)\{\s*animation:\s*none;?\s*\}/);
    expect(rule, 'the reduced-motion rule').toBeTruthy();
    expect(rule![1].split(',').map((s) => s.trim())).toContain(selector);
  });

  it.each(GLYPHS)('$selector is a class the app really draws', ({ source, mark }) => {
    expect(read(source)).toMatch(mark);
  });

  it('is loaded with the global styles', () => {
    expect(read('web/src/styles/global-styles.ts')).toMatch(/import '\.\/working-pulse\.css'/);
  });

  it('iOS breathes the same glyphs and holds still under Reduce Motion', () => {
    const pulse = read('ios-native/Walnut/Views/Shared/WorkingPulse.swift');
    expect(pulse).toMatch(/accessibilityReduceMotion/);
    expect(pulse).toMatch(/active && !reduceMotion/);
    expect(read('ios-native/Walnut/Views/Tasks/TeamStatusViews.swift').match(/\.workingPulse\(/g)).toHaveLength(2);
    expect(read('ios-native/Walnut/Views/Tasks/TaskRow.swift')).toMatch(/circle\.lefthalf\.filled"\)\s*\.foregroundStyle\(Theme\.tint\)\s*\.workingPulse\(true\)/);
  });

  it('no other stylesheet animates a working glyph on its own', () => {
    const others: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (e.name.endsWith('.css') && e.name !== 'working-pulse.css') others.push(full);
      }
    };
    walk(WEB);
    const hits: string[] = [];
    for (const f of others) {
      const css = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!/animation(?:-name)?\s*:\s*(?!none)/.test(m[2])) continue;
        if (/task-circle-running|org-state-working|session-taskbar-dot|task-working-pulse/.test(m[1])) {
          hits.push(`${path.relative(ROOT, f)}: ${m[1].trim()}`);
        }
      }
    }
    expect(hits, 'animate a working glyph only in working-pulse.css').toEqual([]);
  });
});
