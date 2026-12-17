---
name: clone-live-website
description: Rebuild or clone any live website faithfully in a local dev server, matching layout, copy, scroll-driven animation and interactive widgets. Use when given a live URL (with or without a design snapshot) and asked to rebuild, clone, recreate, replicate or "make it faithful". Stack-agnostic. Covers references, extracting the real motion code, a verify-against-live loop, and honest reporting. Details live in references/verification.md and references/pitfalls.md.
---

# Clone a live website

Faithful = same pixels, same copy, same motion mechanics, same widget behavior. Eyeballing produces a sketch, and a sketch gets rejected. The live site is always the final judge.

## 0. Reference material

Collect the references the live site alone can give you, plus a design snapshot only if the user has one.

1. **Live site** (always): copy, routes, images, mobile layout, motion, widgets.
2. **Design snapshot** (optional, e.g. Paper/Figma/PDF): if present, it wins for the static look of the pages it covers. It is usually desktop-only and one page.
3. **No snapshot?** Take your own: full-page and viewport screenshots of every route at 1440x900 and 390x844. These become your pixel references.

## 1. Plan before code

1. Write a short plan inside the new project (routes, stack, units of work, assumptions).
2. Pick the stack. Match the live stack if you can detect it (page source, response headers, bundle names). Otherwise use the project's default.
3. State scope. Default skips: login, accounts, payments, backends. Third-party widgets (booking, chat, maps, video, voice) get the real embed when one can be identified, never a placeholder.
4. Show the user the assumptions as one list and get a go.

## 2. Inventory the live site

1. Routes: sitemap.xml, nav and footer links, robots.txt.
2. Tech: framework, fonts, animation/scroll libraries, third-party embeds.
3. Content: transcribe copy and download images into content files. Add tests that assert each route and key strings exist.
4. Widgets: list every interactive piece (calculators, carousels, tabs, galleries, forms, embeds) and note what happens at each step and each breakpoint.

## 3. Build in order, one section at a time

1. Scaffold, start the dev server on a fixed non-default port, and tell the user the URL.
2. Shared chrome and design tokens first (fonts, colors, spacing scale, header, footer). Then pages, in on-screen order.
3. Subagents are fine for transcription and for independent routes. Never hand over "build the homepage" and accept the output. Give one section at a time with its reference screenshot and the live selector, then diff it before moving on.

## 4. Copy the mechanism, not the look

Motion and behavior are code on the live page. Read it.

1. Find the animation/scroll code in the live bundle (DevTools sources, or fetch the JS and search): library, pin lengths, scrub ranges, easings, thresholds, auto-advance timers, placement or layout algorithms. Port the numbers exactly.
2. Check breakpoints. Elements the live page hides or simplifies on mobile stay hidden or simplified.
3. Match both scroll directions, mid-scroll states, jump-to-anchor, and `prefers-reduced-motion`.
4. Match widget logic, not only visuals (units, rounding, thresholds, which value is the input).
5. Replace placeholders with the real third-party embed once you find how the live page loads it.

## 5. Verify against live

Full recipes are in `references/verification.md`. Minimum loop per section and per route, at 1440, 390 and 320 wide:

1. Pixel-diff the opening viewport against the live page. Target 99%+.
2. At scroll checkpoints, compare animated elements' position, size and rotation to live.
3. Scroll forward, back and jump. Pins must release and state must reset.
4. Drive every widget end to end.
5. Assert zero horizontal overflow and zero page errors.
6. Save the checks as a repeatable test script so later edits cannot regress them.

## 6. Pitfalls

Framework and tooling traps (hydration timing, builds clobbering dev, grid blowout, extension warnings) are in `references/pitfalls.md`. Read it before the first test run.

## 7. Report honestly

State what matches with the numbers (diff %, widths tested, routes covered) and list what still differs. Never claim "fully faithful" for anything not re-checked this session.
