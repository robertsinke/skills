---
name: clone-live-website
description: Rebuild or clone a live website faithfully in a local dev server, matching layout, copy, scroll-driven animation and interactive widgets. Use when the user gives a live URL (optionally plus a Paper/Figma snapshot) and asks to "rebuild", "clone", "recreate" or "make it faithful". Covers planning, extracting real motion code, a verification loop against the live site, and the traps that cost hours.
---

# Clone a live website

Faithful means the same pixels, the same copy, and the same motion mechanics. Eyeballing gets you a sketch. The first pass on a past rebuild was rejected as "very unfaithful" for exactly that reason.

## 1. Plan before code

1. Write a short plan in the project repo (not a pointer or home repo): routes, stack, units of work, assumptions.
2. Pick one source of truth per concern:
   - Design snapshot (Paper/Figma): static look of the pages it covers. Read fonts, colors, spacing and figures from it.
   - Live site: copy, other routes, mobile layout (snapshots are usually desktop only), motion, widgets.
3. State scope up front. Skip login, accounts and backends. Third-party widgets (booking, chat, voice) get the real embed, never a placeholder dialog.
4. Confirm the assumptions with the user in one list, then build.

## 2. Inventory the live site

1. Sitemap and routes. Note the stack from the page source (framework, host, fonts, animation library).
2. Transcribe copy and download images into content files. Add tests that assert routes and key strings exist.
3. Record every interactive widget (calculators, carousels, galleries, chooser flows, embeds) and what each does at each step.

## 3. Build in sections, not in one shot

1. Scaffold the app and start a dev server on a fixed port (for example 4173).
2. Build shared chrome (header, footer, tokens) first, then pages in snapshot order.
3. Subagents are fine for transcription and for independent routes. Do not hand a subagent "build the homepage" and accept the result. Give one section at a time, with the reference screenshot and the live selector, and review each against the live page.

## 4. Copy the motion mechanism, not the look

1. Open the live bundle and find the actual code: library (often GSAP ScrollTrigger), pin lengths, scrub ranges, easings, thresholds, auto-advance triggers, placement algorithms. Port the numbers exactly.
2. Check what the live site does at each breakpoint. Elements hidden on mobile stay hidden (a drawn thread line, for example).
3. Match behavior in both scroll directions, at rest and mid-scroll, plus `prefers-reduced-motion`.
4. Match widget semantics, not just visuals. Example: a currency calculator where the typed amount is in the selected currency and thresholds are in the base currency.

## 5. Verify against the live site

Run Playwright (or `playwright-core` with a cached Chromium) at 1440x900 and 390x844, then narrower (320).

1. Pixel-diff the opening viewport of each page against live. Aim for 99%+.
2. At scroll checkpoints, compare position, size and rotation of animated elements to live.
3. Scroll forward, then back, then jump. Confirm pins release and state resets.
4. Exercise every widget end to end.
5. Check `scrollWidth - innerWidth == 0` and zero page errors on every route.
6. Save these as repeatable tests (`test:browser` script) so later edits cannot regress them.

## 6. Traps

- Wait for hydration before interacting. In dev it can take seconds. Poll for a `__reactContainer*` key on `document`. A test that types too early looks like a dead input.
- Never run `next build` against the dev server's `.next`. It corrupts dev (404s on chunks, dead handlers). Give builds their own folder: `distDir: process.env.NEXT_DIST_DIR ?? ".next"` and `NEXT_DIST_DIR=.next-build next build`.
- Editing `next.config.*` restarts dev. A backgrounded dev process may not come back. Restart it by hand.
- Marquee or carousel tracks inside a CSS grid blow the column out to content width. Use `grid-template-columns: minmax(0, 1fr)` and `min-width: 0`.
- Browser extensions inject body attributes (for example `cz-shortcut-listen`) and trigger hydration warnings. Add `suppressHydrationWarning` to `<body>`. It is not an app bug.
- Port 3000 is often taken. Pick a fixed port and tell the user.

## 7. Report honestly

List what matches (with the numbers: diff %, widths tested), and list what still differs. Do not claim "fully faithful" on anything not re-checked this session.
