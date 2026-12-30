/*
 * Runs INSIDE an html-app island: hands a web link the user pressed up to the page
 * (island-runtime.ts puts this file's text in its own closure, `?raw`; it never runs in the app's
 * document). `post` is the parent's own postMessage and `nonce` a word no other script of the frame
 * can read, so a script cannot say a link was pressed. Plain ES5: any engine may draw the frame.
 */
function wnIslandLinks(post, nonce, type) {
  // Strict: a script's function that this code calls cannot reach its caller (`link`) and post as it.
  'use strict';
  var was = null;

  // A right-press selects the word under it in WebKit: the menu puts back what was selected (as board-runtime.frame.js).
  window.addEventListener('pointerdown', function (e) {
    was = null;
    if (e.button !== 2 && !(e.button === 0 && e.ctrlKey)) return;
    var sel = window.getSelection();
    was = [];
    if (sel) for (var i = 0; i < sel.rangeCount; i++) was.push(sel.getRangeAt(i).cloneRange());
  }, true);

  function putBack() {
    var sel = window.getSelection();
    if (!was || !sel || sel.isCollapsed) return;
    sel.removeAllRanges();
    for (var i = 0; i < was.length; i++) sel.addRange(was[i]);
    was = null;
  }

  // Bubble phase on window: a link the page handles itself (preventDefault) stays its own.
  function link(e, menu) {
    if (e.defaultPrevented) return;
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a || a.hasAttribute('download')) return;
    var href = (a.getAttribute('href') || '').trim();
    if (!/^https?:\/\//i.test(href)) return;
    e.preventDefault();
    if (!e.isTrusted) return;
    if (menu) putBack();
    var browser = !!(e.button === 1 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey);
    try { post({ t: type, n: nonce, href: href, menu: menu, browser: browser, x: e.clientX, y: e.clientY }, '*'); } catch (x) { /* a page that left */ }
  }
  window.addEventListener('click', function (e) { link(e, false); });
  window.addEventListener('auxclick', function (e) { if (e.button === 1) link(e, false); });
  window.addEventListener('contextmenu', function (e) { link(e, true); });
}
