/**
 * Every task kebab button draws its dots with <KebabIcon />, never the ⋮ character.
 * The character's ink comes from the system's font, so it sat on the header's center
 * line on the Mac and 2px high on Linux (2026-11-03, session-header-alignment on CI).
 * Found from the source: any element with the task-kebab-btn class, in any component,
 * is checked, so a new kebab is caught without being listed here.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../../web/src');

function tsxFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return tsxFiles(p);
    return e.name.endsWith('.tsx') ? [p] : [];
  });
}

/** Each element opened with className containing task-kebab-btn, up to its closing tag. */
function kebabButtons(src: string): string[] {
  const out: string[] = [];
  const re = /<(\w+)\b[^>]*?className=["{`][^"}`]*\btask-kebab-btn\b/g;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    const close = src.indexOf(`</${m[1]}>`, m.index);
    expect(close, 'a task-kebab-btn element has a closing tag').toBeGreaterThan(m.index);
    out.push(src.slice(m.index, close));
  }
  return out;
}

describe('task kebab buttons', () => {
  const found = tsxFiles(ROOT).flatMap((file) =>
    kebabButtons(fs.readFileSync(file, 'utf8')).map((jsx) => ({ file: path.relative(ROOT, file), jsx })));

  it('finds the kebabs it guards', () => {
    expect(found.map((f) => f.file)).toEqual(expect.arrayContaining([
      path.join('components', 'tasks', 'TaskKebabMenu.tsx'),
      path.join('components', 'sessions', 'TaskQuickActions.tsx'),
    ]));
  });

  it('draws the dots with KebabIcon, not a font glyph', () => {
    for (const { file, jsx } of found) {
      expect(jsx, `${file}: a task-kebab-btn draws <KebabIcon />`).toContain('<KebabIcon');
      expect(jsx, `${file}: a task-kebab-btn types a glyph (font-dependent ink)`).not.toMatch(/[⋮⋯…•·]/);
    }
  });

  it('sizes the dots with one rule of their own', () => {
    // The first name tried, task-kebab-icon, was the menu rows' 16px icon box, which drew
    // the dots half as large again. The dots' class is theirs alone.
    const css = fs.readdirSync(path.join(ROOT, 'styles')).filter((f) => f.endsWith('.css'))
      .map((f) => fs.readFileSync(path.join(ROOT, 'styles', f), 'utf8')).join('\n');
    expect(css.match(/\.task-kebab-dots\b/g)?.length).toBe(1);
    const tsx = tsxFiles(ROOT).filter((f) => fs.readFileSync(f, 'utf8').includes('task-kebab-dots'));
    expect(tsx.map((f) => path.basename(f))).toEqual(['KebabIcon.tsx']);
  });
});

/**
 * A key's three dots have one drawing per direction: `ICON_MORE` lying, `KebabIcon` upright. The app drew
 * the lying dots five ways (r 1.2 to 1.7 on four different boxes: 2 to 3 px dots at the same 14 px), so the
 * same key read heavier on the Apps page and in Settings than in a session. Found from the source: any svg,
 * `Svg` wrapper or fragment handed to an icon frame (and any .svg file) whose shapes are exactly three circles
 * sharing one axis, in the app, the shipped plugins and the extension, so a new drawing is caught without
 * being listed. Positions are read from number literals only: dots placed by a computed value are not seen.
 */
const REPO = path.resolve(__dirname, '../..');
const DRAWING_ROOTS = ['web/src', 'plugin-store', 'examples', 'packages/browser-extension/src'];

function sourceFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' || e.name === 'dist' ? [] : sourceFiles(p);
    return /\.(tsx?|svg)$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : [];
  });
}

function threeDotDrawings(src: string): Array<'lying' | 'upright'> {
  const out: Array<'lying' | 'upright'> = [];
  const seen = new Set<number>();
  // An svg, an `Svg` wrapper, or a fragment (mail-icons.tsx hands its shapes to `frame(size, <>...</>)`).
  for (const m of src.matchAll(/<(svg|Svg)\b[^>]*>([\s\S]*?)<\/\1>|<>([\s\S]*?)<\/>/g)) {
    const body = m[2] ?? m[3];
    const shapes = [...body.matchAll(/<(circle|path|line|rect|polyline|polygon|ellipse)\b/g)].map((x) => x[1]);
    if (shapes.length !== 3 || shapes.some((shape) => shape !== 'circle')) continue;
    // One drawing is counted once, also when a fragment holds the svg that holds it.
    const at = m.index + m[0].indexOf('<circle');
    if (seen.has(at)) continue;
    seen.add(at);
    const values = (attr: string) => new Set([...body.matchAll(new RegExp(`\\b${attr}=\\{?["']?([0-9.]+)`, 'g'))].map((x) => x[1]));
    const cx = values('cx'), cy = values('cy');
    if (cy.size === 1 && cx.size === 3) out.push('lying');
    else if (cx.size === 1 && cy.size === 3) out.push('upright');
  }
  return out;
}

describe('three dots in a line', () => {
  it('tells a drawing of three dots from other circles', () => {
    expect(threeDotDrawings('<svg viewBox="0 0 14 4"><circle cx="2" cy="2" r="1.5" /><circle cx="7" cy="2" r="1.5" /><circle cx="12" cy="2" r="1.5" /></svg>')).toEqual(['lying']);
    expect(threeDotDrawings('<Svg {...p} fill="currentColor"><circle cx={12} cy={5} r={1.6} /><circle cx={12} cy={12} r={1.6} /><circle cx={12} cy={19} r={1.6} /></Svg>')).toEqual(['upright']);
    expect(threeDotDrawings('return frame(size, <>\n  <circle cx="5.5" cy="12" r="1.7" />\n  <circle cx="12" cy="12" r="1.7" />\n  <circle cx="18.5" cy="12" r="1.7" />\n</>);')).toEqual(['lying']);
    // Three circles that share no axis (a share mark's ends), and dots beside another shape, are other icons.
    expect(threeDotDrawings('<svg><circle cx="4" cy="8" r="2" /><circle cx="12" cy="4" r="2" /><circle cx="12" cy="12" r="2" /></svg>')).toEqual([]);
    expect(threeDotDrawings('<svg><path d="M2 2h12" /><circle cx="3" cy="8" r="1" /><circle cx="8" cy="8" r="1" /><circle cx="13" cy="8" r="1" /></svg>')).toEqual([]);
  });

  it('are drawn once per direction', () => {
    const found = DRAWING_ROOTS.flatMap((root) => sourceFiles(path.join(REPO, root)))
      .flatMap((file) => threeDotDrawings(fs.readFileSync(file, 'utf8')).map((way) => `${path.relative(REPO, file).split(path.sep).join('/')}: ${way}`))
      .sort();
    expect(found).toEqual([
      'web/src/components/common/Icons.tsx: lying',
      // The phone web's message menu: joins one of the two when the direction of its dots is settled.
      'web/src/components/common/PhoneIcons.tsx: upright',
      // The compare trunk's "commits left out" node: a mark in a diagram, not a key.
      'web/src/components/sessions/SessionDiffView.tsx: upright',
      'web/src/components/tasks/KebabIcon.tsx: upright',
    ]);
  });
});
