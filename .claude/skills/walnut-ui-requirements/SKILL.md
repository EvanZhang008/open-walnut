---
name: walnut-ui-requirements
description: The requirements every change the user can see in Walnut must meet (cards, panels, lists, inbox, chat, states and tabs, styling, proof videos), the look (round, quiet, consistent), the UI standard (one look per kind of control) and the design review prompt. MUST read before planning, building, testing or shipping any change to web/src/, the Mac app's web pages or the phone's views. Each rule is one line with an example.
---

# Walnut UI requirements

Read this before you plan a UI change. Each rule is
one sentence; the example under it shows what the rule prevents or requires. The implementation
detail lives elsewhere and is linked, never copied: [web/src/AGENTS.md](../../../web/src/AGENTS.md)
(invariants, menus and overlays), the `walnut-web-frontend` skill (how the SPA works), and the root
[AGENTS.md](../../../AGENTS.md) (test tiers, where browser runs go).

## The standard and the review

- [standard.md](./standard.md): one look per kind of control (the button family, inputs, cards,
  status labels, tokens). Reuse it; never bring a second style. `tests/web/ui-standard-ratchet.test.ts`
  fails on a new one. Its "Text that does not fit" section is rule 11 below in detail: titles and
  names wrap, only metadata cuts; its "Panes" section says how empty panes and widths behave.
- [review-prompt.md](./review-prompt.md): before a new design reaches the user (never for
  a simple change), one independent subagent reviews it with this prompt and scores function, ux and ui out of 10.

## Keep what works

**First, before every numbered rule: the page stays still. What the user can see never moves, folds, reorders or leaves by itself, on any page, whatever he is doing (reading, typing, dictating). Every new design keeps this.**
Why: when something moves or folds by itself he loses his place, and loses what he was in the middle of saying.

- A press only greys. Acknowledge, Reply, choosing an option, Snooze: that card or box turns grey where it stands, at the same height, with all its words, saying what he did. It does not fold to a line, jump to another group or leave.
- Only he clears. Greyed cards leave when he presses Clear (or the view is opened anew), never on a timer and never because he clicked somewhere else.
- Something new that would land inside his view waits behind a dot; his click shows it. Outside his view it is added, and what he sees does not move a pixel. This holds for a new thread in a list and for a new message inside a thread.
- What he said and what was answered stay in full, in time order. Unread is never folded.

Example: drawing a new thread card at the top of the list pushes away the card the user is talking to; a replied card that leaves at once, a pressed card with no grey and no word, and greyed cards that leave on a timer break the same rule. The requirements: on every page, the thread the user is talking to does not move; a card the user has clicked turns grey and stays until Clear removes it; a new conversation is announced by a dot that the user clicks to add it, and may be drawn directly only when that is outside the user's view. A redesign must preserve all of these.

1. **Never drop an existing feature: before you change a card or panel, list everything it has now (buttons, text, links, replies, states, inputs, shortcuts), and after the change check each one is still there and still works.**
   Example: a redesigned thread card must still show the user's reply and deliver it to the task.
2. **Walk the core flows again right after every release, on a copy of the user's data, and add a test for each.**
   Example: replying inside a card, pressing Acknowledge and switching tabs can break in a build that passes its own new tests.

## States, tabs and words

3. **Use as few states and tabs as possible, named with the user's own words, and a tab shows only its own kind.**
   Example: Threads has Needs you / Waiting / Closed; more tabs (All, To read, Done) or a "Known" group make the states hard to tell apart.
4. **A new design ships once its review and tests pass; tell the user in one line in its thread after it is live. Only a real choice of look (which of several designs) goes to him first, and so does any change to a look he did not ask about (a shape, colour, icon or layout beyond his words), as ONE before/after page; his own kinds of decision (a public release, an outward send, spending, credentials, deleting data) stay his.**
   Example: a change that unifies the input boxes must not also turn round keys square; that is a separate change of look and needs the before/after page. Go-live itself needs no question once the work is ready. The page has every option's picture inline, the recommended one on top with its reason; the rest of the work goes on meanwhile.
5. **Plain input is a plain message: never attach what the user types to a question or thread on its own.**
   Example: a message in the main chat carries no automatic "Answer to ..." label.
6. **A card that asks the user to decide holds one decision at a time; several decisions page left and right.**
   Example: the Needs you card of a task row shows no more than a single decision at a time, with left/right paging to reach the others.
7. **The inbox holds only letters the user must act on: no threads, no plugin INFO notices.**
   Example: a plugin's new-message count is not a letter. Rules: [org and inbox](../../../docs/reference/org-and-inbox.md).

## Layout and look

8. **Never fill the screen: an expanded card grows to about 1.5 times its size at most, stays inside its own column, shows the full text on hover, and never pushes its buttons out of view.**
   Example: an expanded Needs you card that fills the whole window hides everything around it.
9. **No hard square corners and no solid highlight blocks; notices, cards and shortcut bars share one frosted glass look.**
   Example: a Needs you card with hard square corners and a solid orange block clashes with the frosted glass notices beside it.
10. **Lists scroll up and down only, never sideways.**
    Example: the Threads view has no horizontal overflow, so it cannot scroll sideways.
11. **Show text in full in a compact layout; never cut it to two lines with an ellipsis.**
    Example: a card summary cut to two lines can hide the part the user needs to act on.
12. **Menus and overlays follow the hard rules in [web/src/AGENTS.md](../../../web/src/AGENTS.md#menus--overlays--hard-rules), and a page's view choice is kept with `usePageView`.**
    Example: the rules prevent menus that overflow the viewport and tabs that reset on reload.

13. **No toast for what the user can already see: a toast is only for a failure he cannot see, news from out of sight, or the Undo of a change that takes its object out of view.**
    Example: creating a calendar event needs no "Event created" card with an Undo in the far corner, because the new block is already on the grid under the pointer. Rules: [standard.md](standard.md#toasts).

## Taste: round, quiet, consistent

These rules keep the look consistent. They hold for every surface (web,
the Mac app, the phone). When in doubt, take the simpler, rounder, quieter one.

14. **Round, not square: boxes and controls are soft and rounded, keys and icon buttons are circles; a box one line tall is a rounded rectangle, never an oval pill.**
    Example: input boxes with 8 px corners and square keys are too square; an oval Threads box is wrong the other way. A message box is 20 px, a one-line box 12 px, keys 50 % ([standard.md](./standard.md#inputs); guard `tests/web/ui-taste-guard.test.ts`).
15. **One shape per kind of element: when one chip, key or box of a kind is a pill, they all are, and when one is not, none is.**
    Example: a single pill among elements of its kind that are not pills looks like a different control. Look at the neighbours before you give an element a shape.
16. **Quiet by default: no colour, icon, badge or line that carries no meaning; keep the user's own icons and their plain colour.**
    Example: replacing a familiar icon, or adding colour and visual elements without meaning, makes the screen harder to read.
17. **A signal is one plain dot: unread or needs-you is a small red dot, never a red number, a "!" mark, a blue dot beside it, or a word saying the same.**
    Example: an Org row shows a plain red dot, with no red number, blue dot or "!" mark, and the VP shows no status.
18. **A row shows its name and its one signal; counts, relative times ("+7"), summaries ("1 thread ...") and statuses belong in the detail view, not the row.**
    Example: a VP row needs only its name, its icon and a red dot for threads, with no "1 thread ..." text and no "+7" time.
19. **A focused field shows only its own edge turning a shade darker: no ring, no glow, no blue or accent edge, on a click or from the keys.**
    Example: the quick bar opens with its field focused, so a thick 2 px blue ring round its box would be a heavy highlight on every open. The caret shows where the words go; only a box to tick or a slider, which has no edge, keeps a keyboard ring ([standard.md](./standard.md#inputs); guard `tests/web/focus-ring-owner-guard.test.ts`).
20. **An empty message box stays empty: no long hint text in it; a placeholder only when it says something the user cannot see otherwise (a reply he has not read yet), in a few words.**
    Example: a hint such as "Send a message to this session... (/ for commands)" clutters an empty session box. The box keeps its name for screen readers (`aria-label`), not on the screen.

## Proof and shipping

21. **Proof is a Playwright video, made after the change is live and never holding it, recorded on a Linux dev host on a copy of the user's data, at the window size and with the flags he uses, at least 1280 px wide, slow enough to see each step and its result.**
    Example: a demo on toy fixtures can look good while the product with realistic data looks bad.
22. **One task ships one thing; when many asks pile onto one task, split them and land them one at a time.**
    Example: a card's new look, its one-decision paging and its expand size are three tasks; in a single task each waits for the others.
23. **Report to the user briefly, with pictures or GIFs instead of long text.**
    Example: a report puts the answer to the user's question at the top and shows an image or a GIF in place of a long block of text.

## Before you land, and after

A simple change (a small one he asked for, copy, CSS, a revert): see it work once in the running page
and land; no tests, agent, review or video. Any other change:

Before: every item of rule 1 the change touches checked, and rules 14 to 20 held on the screens you
touched (nothing restyled that the user did not ask about, rule 4), in the one real use of the
feature the root AGENTS.md asks for. After it is live: the core flows of rule 2, the video of rule
21 watched by you frame by frame, and the one-line note to the user in its thread (rule 4).
