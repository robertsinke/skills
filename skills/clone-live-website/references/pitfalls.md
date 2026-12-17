# Pitfalls

## Any stack

- **Dev servers need time.** Tests that interact before client code is ready look like dead inputs. Wait for a ready signal (framework marker, a data attribute you set on mount) before typing or clicking.
- **Do not build over a running dev server's output folder.** Production builds that share the dev cache corrupt it (404 on chunks, dead handlers). Give builds their own output directory.
- **Config edits restart dev servers.** A backgrounded process may not come back. Check the port after any config change.
- **Fixed port.** Default ports are often taken. Pick one, run on it, and tell the user.
- **Marquees, carousels and wide tracks inside CSS grid/flex** expand the parent to content width and cause page-wide horizontal scroll. Fix with `grid-template-columns: minmax(0, 1fr)` and `min-width: 0` on children, plus `overflow: clip` on the track wrapper.
- **Smooth-scroll libraries** change how scroll events and `scrollTo` behave. Match the live page's library and settings, or the scrub timing will differ.
- **Fonts.** Load the exact families and weights the live page loads. Fallback metrics shift every line break and fail the pixel diff.
- **Hidden-on-mobile elements.** Inspect the live page at phone width before building mobile.
- **Cookie banners and consent dialogs** change screenshots. Handle them the same way on both sites.
- **Reduced motion.** Test with `emulateMedia({ reducedMotion: 'reduce' })`. The live page usually shows a static fallback.

## React / Next.js

- **Hydration marker:** after hydration `document` gains a key starting with `__reactContainer`. Poll for it.
- **Separate dist dir:** `distDir: process.env.NEXT_DIST_DIR ?? '.next'` and `NEXT_DIST_DIR=.next-build next build`.
- **Browser extensions** (ColorZilla's `cz-shortcut-listen`, password managers) add attributes to `<body>`/`<html>` and trigger a hydration-mismatch console error in dev. Add `suppressHydrationWarning` to that element. It is not an app bug.
- **Server vs client random/time values** (dates, `Math.random`) cause real hydration mismatches. Compute them in an effect.
