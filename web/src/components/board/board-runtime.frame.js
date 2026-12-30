/*
 * Board runtime, part 1 of 5 (the core): runs INSIDE the sandboxed board frame.
 * TaskBoardPane.tsx injects it, followed by board-markdown.frame.js (the message
 * renderer, `kit.richText`), board-elements.frame.js, board-items.frame.js and
 * board-sections.frame.js, at the top of the frame's <head>. Plain ES2017, no
 * imports: all five are loaded as strings (`?raw`) and never run in the app's
 * own document.
 *
 * The frame has an opaque origin (sandbox="allow-scripts", no allow-same-origin),
 * so everything goes through postMessage: the host posts `wn-board:data` (refs,
 * threads, marks, seen, projects, checks, choices, reminders,
 * section_seen, composing, composing_choice, composing_mark, note_drafts) and acks; the frame posts requests up. This part owns the state,
 * the bridge, links, the reader's view (kept by the host across a new document: the
 * scroll position, open <details>, a thread read mid-history, the filter, what the
 * reader unfolded), the project statuses and the shared helpers, and
 * hands them to the other parts as `window.__wnBoardKit` (the last part takes it
 * off window before any author script runs).
 */
(function () {
  'use strict';
  if (window.__wnBoardKit) return;

  // The host accepts a frame message only with this nonce. It lives in this
  // closure alone: the host inlines it here, the <script> element is removed
  // before any author script runs, and postMessage is bound now, so a script the
  // board's author wrote cannot speak to the host as the user (post a thread
  // message, set a mark). Author code may still render, style and filter freely.
  var NONCE = '__WN_BOARD_NONCE__';
  var post = window.parent.postMessage.bind(window.parent);
  var defineProperty = Object.defineProperty;
  var createObject = Object.create;
  if (document.currentScript) document.currentScript.remove();

  var state = {
    boardTaskId: '', refs: {}, threads: {}, marks: {}, seen: {}, renderedText: Object.create(null),
    projects: {}, checks: {}, choices: {}, reminders: {}, section_seen: {},
    // Notes the user typed and Walnut has not saved yet, kept by the host across a new document.
    note_drafts: {},
  };
  // composing: the thread the host's composer replies in ('' = none);
  // composingChoice: the choice it answers in the user's own words;
  // composingMark: the <walnut-mark> whose note it writes ("Dictate…");
  // dockHeight: how tall that composer is, so its slot here makes room for it.
  var flags = { hasData: false, filter: '', composing: '', composingChoice: '', ackSays: '', composingMark: '', dockHeight: 0 };
  // Other host messages (the docked composer's sending / sent / send-failed), by type.
  var onHost = {};
  var live = new Set();
  var messageSources = new WeakMap();
  var deferred = new Set();
  var acks = {};
  var counter = { n: 0 };

  var ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  var ACK_TIMEOUT_MS = 30000;
  // A section's status words, shared by <walnut-strip> and <walnut-project>.
  var DEFAULT_LABELS = 'decide:Needs you,wip:Working,wait:Waiting,done:Done';
  // setTimeout's own ceiling is ~24.8 days; a farther reminder is re-armed on the way.
  var MAX_TIMER_MS = 6 * 3600 * 1000;

  function send(msg) {
    var descriptor = createObject(null);
    descriptor.value = NONCE;
    descriptor.enumerable = true;
    defineProperty(msg, 'nonce', descriptor);
    post(msg, '*');
  }
  /** A real user gesture, never a synthetic event an author script dispatched. */
  function trusted(e) { return !!(e && e.isTrusted); }
  function nextId() { counter.n += 1; return counter.n; }

  /** One request, one answer: `cb` runs exactly once, with the ack or a timeout. */
  function request(msg, cb) {
    var reqId = 'wn' + nextId() + '-' + Date.now().toString(36);
    var done = false;
    var timer = setTimeout(function () { finish({ ok: false, error: 'Walnut did not answer. Try again.' }); }, ACK_TIMEOUT_MS);
    function finish(ack) {
      if (done) return;
      // Kept in the browser while Walnut is away: the caller says so, and its end still comes.
      if (ack.kept) { clearTimeout(timer); cb(ack); return; }
      done = true;
      clearTimeout(timer);
      delete acks[reqId];
      cb(ack);
    }
    acks[reqId] = finish;
    msg.reqId = reqId;
    send(msg);
  }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ESC[c]; }); }
  // The one drawn cross of a close or remove key (the app's ICON_CROSS, components/common/Icons.tsx): it takes the
  // key's own text size and colour, as the typed character it replaces did. Never a typed cross: tests/web/typed-symbol-guard.test.ts.
  var CROSS = '<svg class="wn-cross" width="0.6em" height="0.6em" viewBox="0 0 12 12" fill="none" stroke="currentColor"'
    + ' stroke-width="1.7" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M2.25 2.25l7.5 7.5M9.75 2.25l-7.5 7.5"/></svg>';
  // The tick of a point that was read (the app's ICON_CHECK), as tall as its box's words and as heavy as the bold
  // character it replaces. Never a typed tick: tests/web/typed-symbol-guard.test.ts.
  var CHECK = '<svg class="wn-tick" width="1em" height="1em" viewBox="0 0 16 16" fill="none" stroke="currentColor"'
    + ' stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><polyline points="3 8.5 6.5 12 13 4.5"/></svg>';
  // The arrow of a key that goes down to the newest (the app's ICON_ARROW_DOWN). Never a typed arrow:
  // tests/web/typed-symbol-guard.test.ts.
  var ARROW_DOWN = '<svg class="wn-arrow" width="1em" height="1em" viewBox="0 0 16 16" fill="none" stroke="currentColor"'
    + ' stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M8 3v9.5M4 8.5l4 4 4-4"/></svg>';
  // The fold mark of a folded row (the app's ICON_CHEVRON_RIGHT), as tall as the row's words. Never a typed triangle:
  // tests/web/typed-symbol-guard.test.ts.
  var CHEVRON = '<svg class="wn-chevron" width="1em" height="1em" viewBox="0 0 16 16" fill="none" stroke="currentColor"'
    + ' stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><polyline points="6 3 10.5 8 6 13"/></svg>';

  /**
   * "9:40 PM" today, "Nov 20, 9:40 PM" on another day ("Nov 20, 2025, 9:40 PM" in another year):
   * the console's clockTime / pointInTime words (web/src/utils/time.ts), which this frame cannot import.
   */
  function when(ts) {
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    var now = new Date();
    if (d.toDateString() === now.toDateString()) return clock(d);
    var day = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined });
    return day + ', ' + clock(d);
  }

  /** "9:40 PM": the console's clockTime (12-hour, no leading zero, no seconds). */
  function clock(d) {
    return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/[\u202f\u00a0]/g, ' ');
  }

  /** "key:Label,key:Label" → [{ key, label }]; an empty or broken list falls back. */
  function parsePairs(attr, fallback) {
    var out = [];
    String(attr || fallback).split(',').forEach(function (part) {
      var i = part.indexOf(':');
      var key = (i < 0 ? part : part.slice(0, i)).trim();
      var label = (i < 0 ? part : part.slice(i + 1)).trim();
      if (key) out.push({ key: key, label: label || key });
    });
    return out.length || attr === fallback ? out : parsePairs(fallback, fallback);
  }

  function whoOf(author) {
    if (author === 'user') return 'You';
    var id = String(author || '').indexOf('task:') === 0 ? author.slice(5) : '';
    if (id && id === state.boardTaskId) return 'Leader';
    var ref = id ? state.refs[id] : null;
    return ref && ref.title ? ref.title : 'Agent';
  }

  /** Messages in a thread this browser has not read (never the user's own). */
  function unreadIn(id) {
    var list = state.threads[id] || [];
    var seen = state.seen[id] || '';
    var n = 0;
    for (var i = 0; i < list.length; i++) if (list[i].author !== 'user' && list[i].ts > seen) n++;
    return n;
  }

  function newestTs(id) {
    var list = state.threads[id] || [];
    var ts = '';
    for (var i = 0; i < list.length; i++) if (list[i].ts > ts) ts = list[i].ts;
    return ts;
  }

  function renderAll() { live.forEach(function (el) { el.wnRender(); }); }

  /** Read up to the newest message: optimistic here, remembered by the host. */
  function markSeen(id) {
    var ts = newestTs(id);
    if (!id || !ts || (state.seen[id] || '') >= ts) return;
    state.seen[id] = ts;
    send({ t: 'wn-board:seen', thread: id, ts: ts });
    renderAll();
  }

  function addMessage(thread, message) {
    var list = state.threads[thread] || [];
    for (var i = 0; i < list.length; i++) if (list[i].id === message.id) return;
    state.threads[thread] = list.concat([message]);
  }

  function removeMessage(thread, id) {
    var list = state.threads[thread];
    if (!list) return;
    var rest = list.filter(function (m) { return m.id !== id; });
    if (rest.length) state.threads[thread] = rest; else delete state.threads[thread];
  }

  /** innerHTML only when it changed: an unchanged re-render keeps focus and selection. */
  function setHtml(el, html) {
    if (el.wnHtml === html) return;
    el.wnHtml = html;
    el.innerHTML = html;
  }

  function openAncestors(el) {
    for (var p = el.parentElement; p; p = p.parentElement) if (p.tagName === 'DETAILS') p.open = true;
  }

  /** Sections the strip counts: `[data-status]` elements not inside another one. */
  function topSections() {
    var all = document.querySelectorAll('[data-status]');
    var out = [];
    for (var i = 0; i < all.length; i++) {
      var parent = all[i].parentElement;
      if (!parent || !parent.closest('[data-status]')) out.push(all[i]);
    }
    return out;
  }

  /** An option picked, or the user's own words: either one answers a choice. */
  function choiceAnswered(id) { var c = id ? state.choices[id] : null; return !!(c && (c.option || c.text)); }
  /**
   * A section's status for counting and filtering. One that "needs you" only
   * for choices the user has answered (`data-choice="id"` on it, or every
   * <walnut-choice> inside) no longer does: it counts as 'answered' until the
   * leader moves it on.
   */
  function sectionStatus(s) {
    var status = s.getAttribute('data-status') || '';
    if (status !== 'decide') return status;
    if (s.hasAttribute('data-choice') && choiceAnswered(s.getAttribute('data-choice'))) return 'answered';
    var choices = s.querySelectorAll('walnut-choice[id]');
    if (!choices.length) return status;
    for (var i = 0; i < choices.length; i++) if (!choiceAnswered(choices[i].getAttribute('id'))) return status;
    return 'answered';
  }

  /**
   * The statuses <walnut-strip> counts: a project ONCE however many elements
   * carry its `data-project` (a section and an overview row), answered when any
   * of them is; every other top-level `[data-status]` section as itself.
   */
  function countedStatuses() {
    var out = [];
    var at = {};
    topSections().forEach(function (s) {
      var id = s.getAttribute('data-project') || '';
      var status = sectionStatus(s);
      if (!id) { out.push(status); return; }
      if (!Object.prototype.hasOwnProperty.call(at, id)) { at[id] = out.length; out.push(status); return; }
      if (status === 'answered') out[at[id]] = 'answered';
    });
    return out;
  }

  /** The page's threads, one per id. */
  function threadEls() {
    var seenIds = {};
    var out = [];
    var all = document.querySelectorAll('walnut-thread');
    for (var i = 0; i < all.length; i++) {
      var id = all[i].getAttribute('id') || '';
      if (id && !seenIds[id]) { seenIds[id] = true; out.push(all[i]); }
    }
    return out;
  }

  function cssId(id) { return window.CSS && CSS.escape ? CSS.escape(id) : String(id).replace(/["\\]/g, '\\$&'); }

  /**
   * Walnut's project status onto every `[data-project]` element, so the
   * strip, the filter and the board's own CSS follow it. The author's value is
   * kept aside and comes back when Walnut has no status for that project.
   */
  function applyProjects() {
    var all = document.querySelectorAll('[data-project]');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      var cat = state.projects[el.getAttribute('data-project') || ''];
      var status = cat && typeof cat.status === 'string' ? cat.status : '';
      if (status) {
        if (!el.hasAttribute('data-wn-author-status')) el.setAttribute('data-wn-author-status', el.getAttribute('data-status') || '');
        if (el.getAttribute('data-status') !== status) el.setAttribute('data-status', status);
      } else if (el.hasAttribute('data-wn-author-status')) {
        var authored = el.getAttribute('data-wn-author-status');
        el.removeAttribute('data-wn-author-status');
        if (authored) el.setAttribute('data-status', authored); else el.removeAttribute('data-status');
      }
    }
  }

  /** A project's status: Walnut's, else the author's on its section. */
  function projectStatus(id) {
    var cat = state.projects[id];
    if (cat && cat.status) return String(cat.status);
    var section = id ? document.querySelector('[data-project="' + cssId(id) + '"]') : null;
    return section ? section.getAttribute('data-wn-author-status') || section.getAttribute('data-status') || '' : '';
  }

  // ── Reminders (on a <walnut-choice> or a <walnut-thread>) ──

  function reminderOf(target) {
    var r = target ? state.reminders[target] : null;
    return r && typeof r.at === 'string' ? r : null;
  }
  /** Due: Walnut already told the leader, or its time has come (board-items-model.ts reminderDue). */
  function reminderDue(r) {
    if (!r) return false;
    if (r.fired_at) return true;
    var at = Date.parse(r.at);
    return !isNaN(at) && at <= Date.now();
  }
  /** The page's choices and threads, one per id, in document order. */
  function reminderTargets() {
    var seenIds = {};
    var out = [];
    var all = document.querySelectorAll('walnut-choice[id], walnut-thread[id]');
    for (var i = 0; i < all.length; i++) {
      var id = all[i].getAttribute('id') || '';
      if (id && !seenIds[id]) { seenIds[id] = true; out.push(all[i]); }
    }
    return out;
  }
  function dueTargets() {
    return reminderTargets().filter(function (el) { return reminderDue(reminderOf(el.getAttribute('id'))); });
  }
  /** One timer for the nearest pending reminder: the page turns it "due" on time, server or not. */
  var dueTimer = null;
  function scheduleDue() {
    clearTimeout(dueTimer);
    dueTimer = null;
    var next = Infinity;
    Object.keys(state.reminders).forEach(function (k) {
      var r = state.reminders[k];
      if (!r || r.fired_at) return;
      var at = Date.parse(r.at);
      if (!isNaN(at) && at > Date.now() && at < next) next = at;
    });
    if (next === Infinity) return;
    dueTimer = setTimeout(function () { dueTimer = null; renderAll(); scheduleDue(); },
      Math.min(MAX_TIMER_MS, Math.max(0, next - Date.now()) + 50));
  }

  /** Show only sections of status `f` ('' = all). Only what this hid is unhidden. */
  function applyFilter(f, refresh) {
    flags.filter = f;
    topSections().forEach(function (s) {
      var hide = !!f && sectionStatus(s) !== f;
      if (hide && !s.hidden) { s.hidden = true; s.setAttribute('data-wn-hidden', ''); }
      if (!hide && s.hasAttribute('data-wn-hidden')) { s.hidden = false; s.removeAttribute('data-wn-hidden'); }
      // A user's pick opens what it shows; a refresh (new data) leaves open and closed alone.
      if (f && !hide && !refresh && s.tagName === 'DETAILS') s.open = true;
    });
    renderAll();
    if (!refresh) reportView();
  }

  // Page-level passes (board-sections.frame.js: the "updated" dots) that run on
  // new data and when the page's sections change, before the elements render.
  var watchers = [];
  function runWatchers() { watchers.forEach(function (w) { w(); }); }

  /** Shared lifecycle: a component connected while the document still parses
   *  sets up at DOMContentLoaded, once its parsed children are in place. */
  class Base extends HTMLElement {
    connectedCallback() {
      if (document.readyState === 'loading') { deferred.add(this); return; }
      live.add(this);
      if (!this.wnSetUp) { this.wnSetUp = true; this.wnSetup(); }
      this.wnAttach();
      this.wnRender();
    }
    disconnectedCallback() { live.delete(this); deferred.delete(this); this.wnDetach(); }
    wnSetup() {}
    wnAttach() {}
    wnDetach() {}
    wnRender() {}
  }

  // ── The reader's view: every leader write is a new document, and the host keeps
  // what the reader had (the frame cannot: sessionStorage is blocked in its opaque
  // origin), so the new one opens as the old one was left. Elements are named by
  // a path from their nearest ancestor with an id, which survives an edit elsewhere. ──
  var VIEW_MAX_ITEMS = 200;
  var VIEW_NAME_MAX = 8192;
  var view = { restored: false, restoring: false, userMoved: false, reportAfter: false, lastY: 0, kept: null, folds: {} };

  function viewPath(el) {
    var parts = [];
    for (var n = el; n && n.nodeType === 1 && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      if (n.id && document.getElementById(n.id) === n) { parts.unshift('#' + n.id); return parts; }
      var i = 1;
      for (var sib = n.previousElementSibling; sib; sib = sib.previousElementSibling) if (sib.tagName === n.tagName) i++;
      parts.unshift(n.tagName.toLowerCase() + ':' + i);
    }
    return parts;
  }
  function resolveViewPath(parts) {
    if (!Array.isArray(parts) || !parts.length) return null;
    var n = document.body;
    for (var k = 0; k < parts.length && n; k++) {
      var seg = String(parts[k]);
      if (seg.charAt(0) === '#') { n = document.getElementById(seg.slice(1)); continue; }
      var c = seg.lastIndexOf(':');
      var tag = seg.slice(0, c).toUpperCase();
      var want = parseInt(seg.slice(c + 1), 10);
      var hit = null;
      var i = 0;
      for (var ch = n.firstElementChild; ch; ch = ch.nextElementSibling) if (ch.tagName === tag && ++i === want) { hit = ch; break; }
      n = hit;
    }
    return n;
  }
  /** Pinned to the window (a sticky header, a fixed bar): it is at the top whatever is read under it. */
  function pinned(el) {
    for (var n = el; n && n.nodeType === 1 && n !== document.body; n = n.parentElement) {
      var pos = getComputedStyle(n).position;
      if (pos === 'fixed' || pos === 'sticky') return true;
    }
    return false;
  }
  /** What is at the top of the window, under anything pinned there: the element (a Walnut part as a whole) and how far down it starts. */
  function viewAnchor() {
    var x = Math.max(1, Math.floor(window.innerWidth / 2));
    for (var y = 4; y < window.innerHeight * 0.7; y += 24) {
      var el = document.elementFromPoint(x, y);
      if (!el || el === document.body || el === document.documentElement || pinned(el)) continue;
      var host = el.closest ? el.closest(COMPONENTS) : null;
      if (host) el = host;
      var path = viewPath(el);
      if (path.length) return { path: path, top: Math.round(el.getBoundingClientRect().top) };
    }
    return null;
  }
  function captureView() {
    // Open and closed both: the reader may have closed one the author writes open.
    var details = [];
    var closed = [];
    var all = document.querySelectorAll('details');
    for (var i = 0; i < all.length && details.length + closed.length < VIEW_MAX_ITEMS; i++) (all[i].open ? details : closed).push(viewPath(all[i]));
    var threads = {};
    var n = 0;
    threadEls().forEach(function (t) {
      if (n >= VIEW_MAX_ITEMS || t.wnPinned !== false || !t.wnScroll) return;
      threads[t.getAttribute('id')] = { top: Math.round(t.wnScroll.scrollTop) };
      n++;
    });
    return {
      v: 1, y: Math.round(window.scrollY), anchor: viewAnchor(), details: details, closed: closed, threads: threads,
      filter: flags.filter, folds: view.folds,
      // The page's own state, if it keeps one there: the host names the next frame with it (a new pane starts empty).
      name: String(window.name || '').slice(0, VIEW_NAME_MAX),
    };
  }
  var viewTimer = null;
  /** Tell the host what the reader has now (at most every 300 ms). While a restore puts it back, once it is done. */
  function reportView() {
    if (!flags.hasData) return;
    if (view.restoring) { view.reportAfter = true; return; }
    if (viewTimer) return;
    viewTimer = setTimeout(function () {
      viewTimer = null;
      if (view.restoring) view.reportAfter = true; else send({ t: 'wn-board:view', view: captureView() });
    }, 300);
  }
  /** At once: a page's `scroll-behavior: smooth` would animate it, and every frame of that looks like a jump. */
  function jumpTo(y) {
    var root = document.documentElement;
    var was = root.style.scrollBehavior;
    root.style.scrollBehavior = 'auto';
    window.scrollTo(0, y);
    root.style.scrollBehavior = was;
  }
  function scrollToAnchor(v) {
    var el = v.anchor ? resolveViewPath(v.anchor.path) : null;
    if (el && el.getClientRects().length) jumpTo(el.getBoundingClientRect().top + window.scrollY - (Number(v.anchor.top) || 0));
    else if (typeof v.y === 'number') jumpTo(v.y);
    view.lastY = Math.round(window.scrollY);
  }
  /** The kept view onto a new document: once, after its first data render. A move by the reader ends the settling. */
  function restoreView(v) {
    if (view.restored) return;
    view.restored = true;
    if (!v || typeof v !== 'object') return;
    view.restoring = true;
    view.kept = v;
    view.folds = obj(v.folds);
    [[v.details, true], [v.closed, false]].forEach(function (pair) {
      (Array.isArray(pair[0]) ? pair[0] : []).forEach(function (p) {
        var d = resolveViewPath(p);
        if (d && d.tagName === 'DETAILS' && d.open !== pair[1]) d.open = pair[1];
      });
    });
    if (typeof v.filter === 'string' && v.filter && v.filter !== flags.filter) applyFilter(v.filter, true);
    else renderAll();
    var kept = obj(v.threads);
    threadEls().forEach(function (t) {
      var k = kept[t.getAttribute('id')];
      if (k && typeof k.top === 'number' && t.wnKeepAt) t.wnKeepAt(k.top);
    });
    scrollToAnchor(v);
    // Late layout (fonts, images, a thread finding its height) moves things: put the anchor back while it settles.
    [120, 400, 900].forEach(function (ms, i, all) {
      setTimeout(function () {
        if (!view.userMoved) scrollToAnchor(v);
        if (i < all.length - 1) return;
        view.restoring = false;
        view.kept = null;
        // What changed meanwhile (the reader's scroll, a fold) still reaches the host.
        if (view.reportAfter) { view.reportAfter = false; reportView(); }
      }, ms);
    });
  }
  ['wheel', 'touchstart', 'keydown', 'pointerdown'].forEach(function (type) {
    window.addEventListener(type, function () { if (view.restoring) view.userMoved = true; }, { passive: true, capture: true });
  });
  // A scroll nobody asked for while it settles (the author's own "keep the scroll" script, which knows only
  // the old y) is put back at once, so the page never jumps between the two.
  window.addEventListener('scroll', function () {
    if (!view.restoring || view.userMoved || !view.kept || Math.abs(Math.round(window.scrollY) - view.lastY) <= 2) return;
    requestAnimationFrame(function () { if (view.restoring && !view.userMoved) scrollToAnchor(view.kept); });
  }, { passive: true });
  /** The reader unfolded (or folded) a finished item: kept like an open <details>. */
  function setFold(id, open) {
    if (!id) return;
    if (open) view.folds[id] = true; else delete view.folds[id];
    if (flags.hasData) send({ t: 'wn-board:view', view: captureView() });
  }

  // ── The composer's slot: Walnut's composer (voice included) cannot live in this
  // frame (an opaque origin gets no microphone, and the composer is the app's own),
  // so the host lays it over the frame exactly where the thread (or choice) keeps an
  // empty slot of its height. While a slot is on the page, its place goes to the
  // host every frame it moves (scrolling, the thread growing, a section opening). ──
  var slotLoop = 0;
  var slotLast = '';
  function slotHtml() {
    return '<div class="wn-dock-slot" data-wn-ui="" style="height:' + Math.max(48, Math.round(flags.dockHeight || 96)) + 'px"></div>';
  }
  function trackSlot() {
    if (slotLoop) return;
    var tick = function () {
      var el = document.querySelector('.wn-dock-slot');
      // Which box the slot is for, so the host never lays one thread's box over another's slot.
      var target = { thread: flags.composing, choice: flags.composingChoice, mark: flags.composingMark };
      if (!el) {
        slotLoop = 0;
        if (slotLast !== 'none') { slotLast = 'none'; send({ t: 'wn-board:slot', rect: null, thread: target.thread, choice: target.choice, mark: target.mark }); }
        return;
      }
      var r = el.getBoundingClientRect();
      var shown = r.width > 0 && el.getClientRects().length > 0;
      var key = target.thread + '|' + target.choice + '|' + target.mark + '|' + (shown ? [Math.round(r.top), Math.round(r.left), Math.round(r.width)].join(',') : 'hidden');
      if (key !== slotLast) {
        slotLast = key;
        send({
          t: 'wn-board:slot', thread: target.thread, choice: target.choice, mark: target.mark,
          rect: shown ? { top: Math.round(r.top), left: Math.round(r.left), width: Math.round(r.width) } : null,
        });
      }
      slotLoop = requestAnimationFrame(tick);
    };
    slotLoop = requestAnimationFrame(tick);
  }

  // `richText` (the message renderer) is added by board-markdown.frame.js, `Remind` by board-items.frame.js.
  window.__wnBoardKit = {
    state: state, flags: flags, live: live, Base: Base, DEFAULT_LABELS: DEFAULT_LABELS,
    send: send, request: request, trusted: trusted, nextId: nextId, esc: esc, CROSS: CROSS, CHEVRON: CHEVRON, CHECK: CHECK, ARROW_DOWN: ARROW_DOWN, clock: clock, when: when,
    parsePairs: parsePairs, whoOf: whoOf, unreadIn: unreadIn, markSeen: markSeen, addMessage: addMessage,
    removeMessage: removeMessage, renderAll: renderAll, setHtml: setHtml, registerMessageRows: registerMessageRows, openAncestors: openAncestors, topSections: topSections,
    threadEls: threadEls, applyFilter: applyFilter, applyProjects: applyProjects, projectStatus: projectStatus,
    sectionStatus: sectionStatus,
    countedStatuses: countedStatuses,
    choiceAnswered: choiceAnswered, cssId: cssId, watchers: watchers, onHost: onHost,
    reminderOf: reminderOf, reminderDue: reminderDue, reminderTargets: reminderTargets, dueTargets: dueTargets,
    scheduleDue: scheduleDue, reportView: reportView, setFold: setFold, folds: function () { return view.folds; },
    slotHtml: slotHtml, trackSlot: trackSlot,
  };

  function obj(v) { return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }

  // ── Host messages ──
  window.addEventListener('message', function (e) {
    if (e.source !== window.parent) return;
    var d = e.data;
    if (!d || typeof d !== 'object') return;
    if (d.t === 'wn-board:data') {
      state.boardTaskId = String(d.boardTaskId || '');
      state.refs = obj(d.refs);
      state.threads = obj(d.threads);
      state.renderedText = obj(d.renderedText);
      state.marks = obj(d.marks);
      state.seen = obj(d.seen);
      state.projects = obj(d.projects);
      state.checks = obj(d.checks);
      state.choices = obj(d.choices);
      state.reminders = obj(d.reminders);
      state.section_seen = obj(d.section_seen);
      state.note_drafts = obj(d.note_drafts);
      flags.composing = typeof d.composing === 'string' ? d.composing : '';
      flags.composingChoice = typeof d.composing_choice === 'string' ? d.composing_choice : '';
      // What an acknowledged choice says; none: no such key here.
      flags.ackSays = typeof d.ack_says === 'string' ? d.ack_says : '';
      flags.composingMark = typeof d.composing_mark === 'string' ? d.composing_mark : '';
      flags.hasData = true;
      applyProjects();
      scheduleDue();
      // A section that changed status under an active filter follows it (applyFilter renders all).
      runWatchers();
      if (flags.filter) applyFilter(flags.filter, true); else renderAll();
    } else if (d.t === 'wn-board:ack') {
      var cb = acks[d.reqId];
      if (cb) cb(d);
    } else if (d.t === 'wn-board:view') {
      if (flags.hasData) restoreView(d.view);
    } else if (d.t === 'wn-board:dock-height' && typeof d.h === 'number' && d.h > 0) {
      flags.dockHeight = Math.min(600, d.h);
      var slots = document.querySelectorAll('.wn-dock-slot');
      for (var si = 0; si < slots.length; si++) slots[si].style.height = Math.max(48, Math.round(flags.dockHeight)) + 'px';
    } else if (d.t === 'wn-board:scroll-by' && typeof d.dy === 'number' && Number.isFinite(d.dy)) {
      // A wheel over the host's composer scrolls the page under it, as it would over the page.
      window.scrollBy(0, Math.max(-2000, Math.min(2000, d.dy)));
    } else if (typeof d.t === 'string' && Object.prototype.hasOwnProperty.call(onHost, d.t)) {
      onHost[d.t](d);
    }
  });

  // ── A path or a letter in a message (board-markdown.frame.js) opens in the app, a real click only. ──
  // Author HTML can copy row attributes; only generated nodes carry a message source.
  function registerMessageRows(list, thread) {
    for (var i = 0; i < list.children.length; i++) {
      var row = list.children[i];
      var msg = row.getAttribute('data-id') || '';
      messageSources.set(row, { thread: thread, msg: msg });
    }
  }
  function messageOf(a) {
    for (var node = a; node; node = node.parentElement) {
      var source = messageSources.get(node);
      if (source) return source;
    }
    return { thread: '', msg: '' };
  }
  // Called only from the trusted listeners below, so an open it sends is a person's (Recent).
  function openInApp(e) {
    if (!trusted(e)) return;
    var a = e.target && e.target.closest ? e.target.closest('a.wn-file[data-wn-path], a.wn-letter[data-wn-letter], a.file-link, a.letter-link, a.task-link, a.session-link, a[data-walnut-ref]') : null;
    if (!a) return;
    if (a.getAttribute('data-walnut-ref') === 'url') return;
    e.preventDefault();
    var from = messageOf(a);
    if (a.hasAttribute('data-walnut-ref')) { send({ t: 'wn-board:open-ref', href: a.getAttribute('href'), thread: from.thread, msg: from.msg }); return; }
    if (a.classList.contains('wn-file') || a.classList.contains('file-link')) send({ t: 'wn-board:open-file', path: a.getAttribute('data-wn-path') || a.getAttribute('data-file-path'), line: a.getAttribute('data-file-line'), endLine: a.getAttribute('data-file-end-line'), thread: from.thread, msg: from.msg });
    else if (a.classList.contains('task-link')) send({ t: 'wn-board:open-task', id: a.getAttribute('data-task-id'), human: true });
    else if (a.classList.contains('session-link')) send({ t: 'wn-board:open-session', id: a.getAttribute('data-session-id') });
    else send({ t: 'wn-board:open-letter', id: a.getAttribute('data-wn-letter') || a.getAttribute('data-letter-id') });
  }
  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0 || !trusted(e)) return;
    openInApp(e);
  });
  // The links have no href (a `#` would jump the frame), so Enter opens them too.
  document.addEventListener('keydown', function (e) {
    if (e.defaultPrevented || e.key !== 'Enter' || !trusted(e)) return;
    openInApp(e);
  });

  // ── Links: a sandboxed frame cannot open a tab, and a same-page `#` link in a
  // srcdoc document would navigate the frame to the app's own URL. ──
  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0) return;
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    // A script's synthetic click must not open a link: a plugin that handles it
    // moves the whole console (LinkCaptureHost.tsx). `#` jumps stay script-driven.
    if (!trusted(e) && (a.getAttribute('href') || '').charAt(0) !== '#') { e.preventDefault(); return; }
    var href = a.getAttribute('href') || '';
    e.preventDefault();
    if (href.charAt(0) === '#') {
      var id = href.slice(1);
      try { id = decodeURIComponent(id); } catch (err) { /* keep the raw id */ }
      var target = id ? (document.getElementById(id) || document.getElementsByName(id)[0]) : null;
      if (target) { openAncestors(target); target.scrollIntoView(); } else if (!id) window.scrollTo(0, 0);
      return;
    }
    // A modifier click is the reader asking for the browser (plugin link handlers
    // take only a plain click, LinkCaptureHost.tsx).
    var modified = !!(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey);
    if (/^https?:\/\//i.test(href)) send({ t: 'wn-board:open-link', href: href, modified: modified });
  });
  // A right-click on a web link opens the console's link menu (open in the plugin that
  // handles it, in the default browser, copy) at the same spot on the host's page.
  // WebKit selects the word under a right-press before `contextmenu`: the link menu
  // puts back the selection the press found (plugins/link-menu-selection.ts).
  var menuPress = null;
  document.addEventListener('pointerdown', function (e) {
    if (e.button !== 2 && !(e.button === 0 && e.ctrlKey)) { menuPress = null; return; }
    var sel = window.getSelection();
    var ranges = [];
    if (sel) for (var ri = 0; ri < sel.rangeCount; ri++) ranges.push(sel.getRangeAt(ri).cloneRange());
    menuPress = { text: sel && !sel.isCollapsed ? sel.toString() : '', at: Date.now(), ranges: ranges };
  }, true);
  document.addEventListener('contextmenu', function (e) {
    if (e.defaultPrevented || !trusted(e)) return;
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    var href = a.getAttribute('href') || '';
    if (!/^https?:\/\//i.test(href)) return;
    e.preventDefault();
    var press = menuPress;
    menuPress = null;
    var sel = window.getSelection();
    var live = sel && !sel.isCollapsed ? sel.toString() : '';
    if (press && sel && live && Date.now() - press.at <= 1500 && press.text.trim() !== live.trim()) {
      sel.removeAllRanges();
      for (var rj = 0; rj < press.ranges.length; rj++) sel.addRange(press.ranges[rj]);
    }
    send({ t: 'wn-board:link-menu', href: href, x: e.clientX, y: e.clientY });
  });

  // ── The reader's view goes to the host as it changes (scrolling, a <details> opened or closed) ──
  window.addEventListener('scroll', reportView, { passive: true });
  // toggle does not bubble: capture. An opened <details> also brings its pinned threads to their newest message.
  document.addEventListener('toggle', function (e) {
    var d = e.target;
    if (!d || d.tagName !== 'DETAILS') return;
    if (d.open) {
      var inside = d.querySelectorAll('walnut-thread');
      for (var i = 0; i < inside.length; i++) if (inside[i].wnRepin) inside[i].wnRepin();
    }
    reportView();
  }, true);

  // ── Recount the strip and the unread total when sections change ──
  var COMPONENTS = 'walnut-strip, walnut-unread, walnut-task, walnut-thread, walnut-mark, walnut-project, walnut-check, walnut-choice';
  var recountTimer = null;
  function recount() {
    if (recountTimer) return;
    recountTimer = setTimeout(function () {
      recountTimer = null;
      if (flags.hasData) runWatchers();
      live.forEach(function (el) { if (el.wnRecount) el.wnRender(); });
    }, 120);
  }

  function ready() {
    deferred.forEach(function (el) { deferred.delete(el); if (el.isConnected) el.connectedCallback(); });
    new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        var t = records[i].target;
        // The components' own re-renders are not section changes (and would loop).
        if (t.nodeType !== 1 || !t.closest(COMPONENTS)) {
          recount();
          return;
        }
      }
    }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-status'] });
    send({ t: 'wn-board:ready' });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready);
  else setTimeout(ready, 0);
})();
