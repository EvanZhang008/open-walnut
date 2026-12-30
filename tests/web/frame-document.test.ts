/**
 * Walnut's block runs before anything the author of a framed document wrote
 * (web/src/utils/frame-document.ts): a script ahead of it could read the nonce its messages carry.
 */
import { describe, expect, it } from 'vitest'
import { injectAtHeadTop, newFrameNonce } from '../../web/src/utils/frame-document'

const B = '<script>walnut</script>'

describe('injectAtHeadTop', () => {
  it.each([
    ['its own head', '<!doctype html><html lang="en"><head data-x=">"><title>t</title>', `<!doctype html><html lang="en"><head data-x=">">${B}<title>t</title>`],
    ['no head', '<html><body>x', `<html><head>${B}</head><body>x`],
    ['a doctype alone', '<!DOCTYPE html>\n<p>x', `<!DOCTYPE html>\n<head>${B}</head><p>x`],
    ['a header is no head', '<html><header>x', `<html><head>${B}</head><header>x`],
  ])('%s', (_name, html, want) => expect(injectAtHeadTop(html, B)).toBe(want))

  it.each([
    '<!doctype html><html><script>steal()</script><head></head>',
    '<!doctype html><script>steal("<head>")</script><head></head>',
    '<!doctype html><!-- <head> --><html><head><script>steal()</script></head>',
    '<!doctype html><html x=a"><script>steal()</script>" ><head>',
    '<!doctype html><html><head x=a"><script>steal()</script>" >',
    '<!doctype html><html x=a"="><script>steal()</script>"><head>',
    '<!doctype html><html x=\u00a0"><script>steal()</script>"><head>',
    '<!doctype html><html "><script>steal()</script>"><head>',
    '<!doctype html><html x=="><script>steal()</script>"><head>',
    '<!doctype html SYSTEM "about:legacy-compat"><html><script>steal()</script><head>',
  ])('comes before any script and outside any comment: %s', (html) => {
    const out = injectAtHeadTop(html, B)!
    expect(out.slice(0, out.indexOf(B))).not.toMatch(/<script|<!--/)
  })

  it('leaves a bare fragment to its caller', () => expect(injectAtHeadTop('<p>x</p>', B)).toBeNull())
})

it('makes a new nonce each time', () => {
  expect(newFrameNonce()).toMatch(/^[0-9a-f]{32}$/)
  expect(newFrameNonce()).not.toBe(newFrameNonce())
})
