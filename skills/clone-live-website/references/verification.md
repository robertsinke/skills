# Verification recipes

Use Playwright (`playwright-core` plus any cached Chromium is enough; no browser download needed). Set the browser path with an env var and fall back to the Playwright default. Keep the live URL and the local URL as variables.

## Setup

```js
const { chromium } = require('playwright-core');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true });
const sizes = [[1440, 900], [390, 844], [320, 640]];
```

Open both sites in the same viewport. Wait for the load event, then 1-2 s for fonts, entrance animation and lazy images. Block or dismiss cookie banners the same way on both.

## 1. Opening-viewport pixel diff

1. Screenshot live and local, same viewport, same scroll (0).
2. Compare with `pixelmatch` + `pngjs` (threshold ~0.1). Report matched pixels as a percent.
3. Below 99%: view the diff image, fix the largest block first (usually font, line-height or image crop).

## 2. Scroll checkpoints

Pick 5-10 scroll positions per page (0, section tops, mid-pin, pin end). At each, on both sites:

```js
await page.evaluate(y => window.scrollTo(0, y), y);
await page.waitForTimeout(600);               // let scrub/ease settle
const box = await page.locator(sel).evaluate(el => {
  const r = el.getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height, t: getComputedStyle(el).transform, o: getComputedStyle(el).opacity };
});
```

Compare to live within 1-2 px and a few hundredths of opacity. Smooth-scroll libraries (Lenis, Locomotive) may ignore `scrollTo`. Use `page.mouse.wheel` in small steps if positions do not move.

Pin length and scrub range: measure the page's total scroll height on both sites. A mismatch means the pin distance is wrong.

## 3. Direction and reset

Scroll down to the end, back to the top, then jump to the middle. Compare the same checkpoints. Pins must release, transforms must return, and state must not leak.

## 4. Widgets

For each widget, script the real flow (type, click, select, open the embed). Assert outputs against values read from the live site for the same inputs. Re-run at mobile width, because layouts and thresholds can differ.

## 5. Health checks per route and size

```js
const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth); // expect 0
page.on('pageerror', e => errors.push(String(e)));                                                // expect []
```

## 6. Make it repeatable

Put these in a `test:browser` script using the runner the project already has (`node --test`, Vitest, Playwright Test). Read the base URL from an env var, and have the script fail clearly when no server is running.
