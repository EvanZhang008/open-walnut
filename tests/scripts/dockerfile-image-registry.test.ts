/**
 * Every container image this repo builds on comes from ECR (ECR Public's copy of
 * Docker Hub's library for the stock ones), never straight from Docker Hub or
 * another outside registry.
 *
 * Why: one registry for every image, with no anonymous pull limit per address
 * (Docker Hub has one, and a hosted runner shares its address with other jobs),
 * and a code scanner flags each Dockerfile line that pulls from outside ECR
 * (2026-12-18: four lines).
 *
 * Scans every tracked Dockerfile, so a new one or a new FROM / COPY --from line
 * fails here, plus the image names code builds or pulls by itself.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const REPO = path.resolve(__dirname, '../..')

/** ECR Public, or a private ECR registry. */
const ECR = /^(public\.ecr\.aws\/|\d{12}\.dkr\.ecr\.[a-z0-9-]+\.amazonaws\.com(\.cn)?\/)/
/** Images this repo builds and tags itself (the fleet's base is tagged from an ECR image). */
const LOCAL = /^walnut-[a-z0-9-]+(:[\w.-]+)?$/

/** The image references of one Dockerfile that are not from ECR, as "line -> ref". */
function outsideImages(text: string): string[] {
  const bad: string[] = []
  // A `# syntax=` directive pulls the Dockerfile frontend image itself.
  for (const m of text.matchAll(/^#\s*syntax\s*=\s*(\S+)/gim)) if (!ECR.test(m[1]!)) bad.push(`${m[0]} -> ${m[1]}`)
  // Comment lines go first: Docker never continues a comment onto the next line.
  const code = text.split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n')
  const args = new Map<string, string>()
  const stages = new Set<string>()
  const resolve = (ref: string) => ref.replace(/\$\{(\w+)(?::?-([^}]*))?\}|\$(\w+)/g, (_, a?: string, def?: string, b?: string) => args.get((a ?? b)!) ?? def ?? '')
  const check = (ref: string, raw: string) => {
    const r = resolve(ref)
    if (r === 'scratch' || stages.has(r.toLowerCase()) || /^\d+$/.test(r) || LOCAL.test(r) || ECR.test(r)) return
    bad.push(`${raw.trim()} -> ${r}`)
  }
  for (const raw of code.replace(/\\\r?\n/g, ' ').split(/\r?\n/)) {
    const line = raw.trim().replace(/^ONBUILD\s+/i, '')
    if (!line) continue
    const arg = /^ARG\s+(.*)$/i.exec(line)
    if (arg) {
      for (const m of arg[1]!.matchAll(/(\w+)=("[^"]*"|'[^']*'|\S*)/g)) args.set(m[1]!, resolve(m[2]!.replace(/^["']|["']$/g, '')))
      continue
    }
    const from = /^FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/i.exec(line)
    if (from) { check(from[1]!, raw); if (from[2]) stages.add(from[2].toLowerCase()); continue }
    if (!/^(COPY|ADD|RUN)\b/i.test(line)) continue
    // COPY --from=<image> and RUN --mount=...,from=<image>
    for (const m of line.matchAll(/(?:--|,|=)from=([^\s,]+)/gi)) check(m[1]!, raw)
  }
  return bad
}

const dockerfiles = execFileSync('git', ['ls-files'], { cwd: REPO, encoding: 'utf8' })
  .split('\n')
  .filter((f) => /(^|\/)(Dockerfile[^/]*|[^/]+\.Dockerfile|Containerfile)$/.test(f))

describe('container images come from ECR', () => {
  it('the checker flags outside images and passes ECR, stages, args and local tags', () => {
    expect(outsideImages('FROM node:22-bookworm-slim')).toHaveLength(1)
    expect(outsideImages('FROM docker.io/library/debian:12')).toHaveLength(1)
    expect(outsideImages('FROM public.ecr.aws/docker/library/debian:12\nCOPY --from=oven/bun:1.4.4 /a /b')).toHaveLength(1)
    expect(outsideImages('ARG R=docker.io/library\nFROM ${R}/ubuntu:24.04@sha256:00')).toHaveLength(1)
    expect(outsideImages('FROM --platform=$BUILDPLATFORM \\\n  quay.io/x/y:1 AS b')).toHaveLength(1)
    expect(outsideImages('FROM public.ecr.aws/x/y:1\nRUN --mount=type=bind,from=oven/bun:1.4.4,source=/b,target=/b true')).toHaveLength(1)
    expect(outsideImages('# syntax=docker/dockerfile:1\nFROM public.ecr.aws/x/y:1')).toHaveLength(1)
    expect(outsideImages('# docker run x \\\nFROM node:22')).toHaveLength(1)
    expect(outsideImages('ARG R=${X:-docker.io/library}\nFROM ${R}/debian:12')).toHaveLength(1)
    expect(outsideImages([
      'ARG R=public.ecr.aws/docker/library',
      'FROM ${R}/ubuntu:24.04@sha256:00 AS build',
      'FROM 123456789012.dkr.ecr.us-west-2.amazonaws.com/x:1',
      'COPY --from=Build /a /b',
      'ARG A=1 B=public.ecr.aws/docker/library',
      'FROM ${B}/debian:12',
      'FROM ${C:-public.ecr.aws/docker/library}/debian:12',
      'COPY --from=0 /a /b',
      'FROM walnut-fleet-base:node22-bookworm-slim',
      'FROM scratch',
    ].join('\n'))).toEqual([])
  })

  it('finds the Dockerfiles it guards', () => {
    expect(dockerfiles).toEqual(expect.arrayContaining(['Dockerfile.onboarding', 'infra/kubernetes/Dockerfile', 'scripts/net-sim/image/Dockerfile']))
  })

  it.each(dockerfiles)('%s pulls only from ECR', (file) => {
    expect(outsideImages(fs.readFileSync(path.join(REPO, file), 'utf8'))).toEqual([])
  })

  it('the images code builds or pulls by itself come from ECR', () => {
    const fleet = fs.readFileSync(path.join(REPO, 'tests/fleet/fleet.ts'), 'utf8')
    const pub = /public:\s*'([^']+)'/.exec(fleet)?.[1]
    expect(pub).toMatch(ECR)
    const rehearsal = fs.readFileSync(path.join(REPO, 'scripts/release-rehearsal/small-host-copyless.mjs'), 'utf8')
    const inline = /const DOCKERFILE = `([^`]*)`/.exec(rehearsal)?.[1]
    expect(inline).toBeDefined()
    expect(outsideImages(inline!)).toEqual([])
  })
})
