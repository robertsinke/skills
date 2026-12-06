---
name: inhouse-brand-guidelines
description: >-
  Applies Inhouse's official brand colors and typography to any sort of artifact
  that may benefit from having Inhouse's look-and-feel. Use it when brand colors
  or style guidelines, visual formatting, or company design standards apply.
---
# Inhouse brand guidelines

Use this skill whenever an artifact should look and read as Inhouse: decks, documents, web, social, diagrams, one-pagers, and templates. Load `tokens.css` beside this file for a ready-to-paste variable block.

The look is calm and generous. White and paper do most of the ground. Carbon sets the type. Inhouse blue is the single brand accent. Office colours only mark offices.

## Palette

### Core

| Name | Hex | Role |
| --- | --- | --- |
| White | `#FFFFFF` | Default ground for pages, documents, and print |
| Carbon | `#242424` | Headlines, body text, and dark surfaces |
| Inhouse blue | `#2463EB` | Brand accent only: primary actions, one moment per view |
| Paper | `#FCFCFC` | Near-white ground for large light areas |

Inhouse blue is the accent. It does not mark an office.

### Office set

Use these only to mark an office: a tag, a rule, or a small block. A suggested rule is one office colour per view. Never use them as general accents, links, or primary buttons.

| Name | Hex | Role |
| --- | --- | --- |
| Office green | `#3F6656` | People office |
| Office red | `#AE6A50` | Process office |
| Office plum | `#734D68` | Third office |

### Greys

For rules, captions, and surfaces. They do not set running text, except graphite on white for captions and secondary labels.

| Token | Name | Hex |
| --- | --- | --- |
| `--inhouse-grey-100` | Cloud | `#EDEFF7` |
| `--inhouse-grey-200` | Smoke | `#D3D6E0` |
| `--inhouse-grey-300` | Steel | `#BCBFCC` |
| `--inhouse-grey-400` | Space | `#9DA2B3` |
| `--inhouse-grey-500` | Graphite | `#6E7180` |

Proportion: mostly white and cloud, carbon for type, blue for about one element in ten.

## Tokens

Colour tokens: `--inhouse-white`, `--inhouse-carbon`, `--inhouse-blue`, `--inhouse-paper`, `--inhouse-green`, `--inhouse-plum`, `--inhouse-red`.

Role tokens: `--inhouse-accent` resolves to blue; `--inhouse-office-people`, `--inhouse-office-process`, and `--inhouse-office-third` resolve to green, red, and plum.

Grey tokens: `--inhouse-grey-100` through `--inhouse-grey-500`, cloud to graphite.

```css
:root {
  --inhouse-white: #ffffff;
  --inhouse-carbon: #242424;
  --inhouse-blue: #2463eb;
  --inhouse-paper: #fcfcfc;

  --inhouse-green: #3f6656;
  --inhouse-plum: #734d68;
  --inhouse-red: #ae6a50;

  --inhouse-accent: var(--inhouse-blue);
  --inhouse-office-people: var(--inhouse-green);
  --inhouse-office-process: var(--inhouse-red);
  --inhouse-office-third: var(--inhouse-plum);

  --inhouse-grey-100: #edeff7; /* cloud */
  --inhouse-grey-200: #d3d6e0; /* smoke */
  --inhouse-grey-300: #bcbfcc; /* steel */
  --inhouse-grey-400: #9da2b3; /* space */
  --inhouse-grey-500: #6e7180; /* graphite */
}
```

The same block, plus type tokens, lives in `tokens.css`.

## Typography

Signifier is the display face for titles and headlines. It is a licensed font. Where Signifier is not available, use Instrument Serif as the stand-in, and say so on internal drafts.

Geist is the face for body copy, captions, tables, and interface labels.

Stacks:

- Display: `"Signifier", "Instrument Serif", Georgia, "Times New Roman", serif`
- Body: `"Geist", "Helvetica Neue", Helvetica, Arial, sans-serif`

Scale and tracking:

| Style | Size | Tracking |
| --- | --- | --- |
| Display | 150 px | -3% |
| H1 | 100 px | -3% |
| H2 | 75 px | -3% |
| H3 | 60 px | -3% |
| H4 | 36 px | -3% |
| Body | 24 px | -2% |
| Caption | 20 px | 0% |

Scale these down proportionally on small canvases. Keep the same face roles and tracking.

## Logo

The logo is a lowercase lockup of the mark plus the wordmark `inhouse`. In prose, always write Inhouse with a capital I. Use the official supplied files. Never rebuild the lockup in another typeface.

- **Primary.** Carbon on white or cloud. The default for web, decks, and documents.
- **Secondary.** White on carbon, photography, and Inhouse blue.
- **Mark.** The mark may stand alone for avatars, favicons, and tight spaces, in the same two colourways.

Place the logo in a corner or at the optical centre of the layout. Do not leave it floating mid-edge, and do not crop it.

Clear space is equal to the height of the mark, on all four sides. Nothing else enters this zone.

On screen, the lockup is never narrower than 90 px. A minimum size for the mark alone, and for print, is not yet defined.

Do not:

- use colours outside the official palette
- change the opacity
- stretch or alter its proportions
- rotate it
- outline it
- apply gradients

The Softriver logo kit holds the source files (SVG, PNG, emblem, favicons). Logo fill in those files is `#272625`. Carbon in this system is `#242424`. Prefer the official files as supplied. Do not use Softriver Logo 3 or navy `#194168`.

## Contrast

WCAG 2.x, computed from the official hex values. AA needs 4.5:1 for body text and 3:1 for large text (24 px, or 19 px bold) and interface parts.

| Pair | Ratio | Use |
| --- | --- | --- |
| Carbon on white | 15.52:1 | Body and headings, default |
| Carbon on paper | 15.13:1 | Body and headings |
| Carbon on cloud | 13.52:1 | Body and headings |
| White on carbon | 15.52:1 | Reversed text and lockups |
| White on Inhouse blue | 5.17:1 | Labels and text on the accent |
| Inhouse blue on white | 5.17:1 | Accent text on white |
| Inhouse blue on cloud | 4.51:1 | Accent text on cloud, just meets AA |
| Inhouse blue on carbon | 3.00:1 | Large text and UI only. Do not use for body copy |
| White on green | 6.47:1 | Tags and text on People office |
| White on plum | 7.02:1 | Tags and text on the third office |
| White on red | 4.22:1 | Large type, tags, and rules only. Set small text in carbon |
| Graphite on white | 4.84:1 | Captions and secondary labels |
| Graphite on cloud | 4.22:1 | Large text and UI only |
| Space, steel, or smoke on white | 2.54 / 1.83 / 1.45 | Decorative only |

On carbon, set type in white. Green on carbon is 2.40:1 and plum on carbon is 2.21:1, so use white text on those surfaces. Red on carbon is 3.68:1, large text only.

Do not set office colours as text on each other, or on Inhouse blue. Those pairs sit far below AA.

## Copy

- Always write Inhouse with a capital I. The logo lockup stays lowercase.
- English.
- No em dashes.
- No "x, not y" phrasing.

## How to apply

Work through this list for every artifact.

1. Load `tokens.css` or paste the variable block. Use the tokens for every colour. Do not invent one-off hex values.
2. Set the ground to white or paper. Set type in carbon. Use graphite only for captions and secondary labels.
3. Set titles in Signifier (or Instrument Serif as the stand-in). Set body and UI in Geist. Keep the scale and tracking.
4. Give Inhouse blue one job in the view: a button, a link, or a single band. Do not also use an office colour as a second accent.
5. Use green, red, or plum only when the artifact is about that office. One office colour per view.
6. Place the official logo in a corner or at the centre, with clear space, at or above 90 px on screen, in an official colourway.
7. Check contrast for every text pair against the table above. For red backgrounds, keep type large or switch small type to carbon.
8. Check the copy rules before you ship.

**Decks.** Paper or white slides, Signifier titles, Geist body, logo in a corner, one blue action. Office tags only on office-specific slides.

**Documents.** Carbon on white or paper. Graphite captions. Blue for links and the primary action. Generous margins.

**Web.** Attach the tokens. Accent for links, focus, and primary buttons. Office colours only on office sections. Meet AA for body text.

**Social.** Official lockup or mark, official colourways, corners or centre. Do not recolour, outline, or stretch the logo. Keep type large enough to read at small sizes.
