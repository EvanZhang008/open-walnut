/**
 * tightAwk (src/providers/tmp-path-awk.ts): an awk program without the spaces between tokens that no awk needs.
 * 2026-12-23: the readback check's program had grown to 106 KB against the 100 KB one argv string may hold, and
 * three size guards went red on main. The whole readback suite runs on the tight program, so what it does is
 * guarded there; here: what a space may never be taken from, and that the tight program gives the same output.
 */
import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { slimAwk, tightAwk } from '../../src/providers/tmp-path-awk.js'
import { READBACK_GUARD_COMMAND } from '../../src/providers/readback-guard-hook.js'

describe('tightAwk: the spaces an awk program does not need', () => {
  it.each([
    ['x = a ", " b', 'x=a", "b'],
    ['if (a == 1) { b = 2; c++ } else { d = "x  y" }', 'if(a==1){b=2;c++}else{d="x  y"}'],
    ['function f(a, b,   i, n) { return a b }', 'function f(a,b,i,n){return a b}'],
    ['for (k in A) if (!(k in B)) n++', 'for(k in A)if(!(k in B))n++'],
    ['print "a" x > F; close(F)', 'print"a"x>F;close(F)'],
    ['while ((getline line < F) > 0) n++', 'while((getline line<F)>0)n++'],
  ])('%s', (src, want) => {
    expect(tightAwk(src)).toBe(want)
  })

  it.each([
    ['two words stay apart', 'else if (x) y = k in A', 'else if(x)y=k in A'],
    ['a name before "(" is joined to it, never called', 'x = a (b + 1)', 'x=a (b+1)'],
    ['a string or a closing bracket before "(" too', 'x = "a" (b) (c) A[1] (d)', 'x="a" (b) (c)A[1] (d)'],
    ['two signs stay two', 'x = a - -b + +c; y = i++ + j', 'x=a- -b+ +c;y=i++ +j'],
    ['a field after a name', 'print x $1', 'print x $1'],
    ['a division after a name is left as written', 'x = a / b; y = (a) / 2', 'x=a /b;y=(a)/2'],
  ])('%s', (_name, src, want) => {
    expect(tightAwk(src)).toBe(want)
  })

  it('a string and a regex literal are copied as they are, with the quotes, slashes and brackets inside them', () => {
    expect(tightAwk('s = "a  \\" # b" t')).toBe('s="a  \\" # b"t')
    expect(tightAwk('if (s ~ /a  b|[\\/ ]c \\/ "d  e"/) n = 1')).toBe('if(s~/a  b|[\\/ ]c \\/ "d  e"/)n=1')
    expect(tightAwk('gsub(/ +$/, "", s); sub(/^[] ]+/, "", s)')).toBe('gsub(/ +$/,"",s);sub(/^[] ]+/,"",s)')
    expect(tightAwk('return /a b/ ? 1 : 0')).toBe('return /a b/?1:0')
    expect(tightAwk('/^a b/ { n++ }')).toBe('/^a b/{n++}')
    expect(tightAwk('exit /a  b/ ? 1 : 0')).toBe('exit /a  b/?1:0')
    expect(tightAwk('if (s ~ /[[:space:],]x  y/) n = 1')).toBe('if(s~/[[:space:],]x  y/)n=1')
  })

  it('a comment at a line\'s end goes, and a line left empty with it', () => {
    expect(tightAwk('a = 1   # the first\n   # all of it\nb = "#" # two')).toBe('a=1\nb="#"')
  })

  it.each(['x = } / 2', 's = "no end', 'if (s ~ /no end) n = 1', 'if (s ~ /[/]x  y/) n = 1', 'if (s ~ /[[:space:]/]x  y/) n = 1'])('what it cannot read throws: %s', (src) => {
    expect(() => tightAwk(src)).toThrow(/tightAwk/)
  })

  it('a tight program prints what the written one prints', () => {
    const src = `
      function join(a, b,   s) { s = a " - " b; return s }
      # a comment line
      BEGIN {
        n = 0; x = 7; y = 2
        A["k one"] = 1; A["k2"] = 2
        for (k in A) if (k ~ / one$/) n += A[k]   # one match
        s = join("a  b", x / y) " " (x - -y) " " (x > y ? "more" : "less")
        if (!("zz" in A) && s !~ /^b/) n++
        gsub(/ +/, " ", s); sub(/[\\/]/, "|", s)
        printf "%s|%d|%s\\n", s, n, (n == 2) ? "two" : "other"
      }`
    const run = (p: string) => spawnSync('awk', [p], { encoding: 'utf8', input: '' }).stdout
    const tight = tightAwk(slimAwk(src))
    expect(tight.length).toBeLessThan(slimAwk(src).length * 0.85)
    expect(run(tight)).toBe(run(src))
    expect(run(tight)).toBe('a b - 3.5 9 more|2|two\n')
  })

  it('the readback program is the tight one: no statement keeps a space around its "="', () => {
    expect(READBACK_GUARD_COMMAND).not.toMatch(/\n[A-Z]+ = /)
    expect(READBACK_GUARD_COMMAND.length).toBeLessThan(98 * 1024)
  })
})
