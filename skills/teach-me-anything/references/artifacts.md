# Optional Artifacts: Slide Deck & Podcast Source

These are on-request outputs generated FROM a teaching session — they capture and distill what was taught so Natalia can review on the go. Generate them only when she asks ("make a deck", "podcast version", "deploy that"), or offer them once after a Full Curriculum completes.

> **Note on paths:** the deck repo is a folder you choose. If it doesn't exist yet, create it (`git init`, GitHub Pages setup) and confirm the GitHub remote/username with Natalia before deploying — don't assume the Pages URL.

---

## Slide Deck (reveal.js, mobile-first)

### Deck Philosophy

These decks are for **mobile review on the go** — revisiting what was learned while commuting, waiting in line, etc. The deck should feel like flipping through a beautifully designed study guide that follows the same narrative arc as the teaching.

### Deck Structure

The deck mirrors the curriculum's chapter structure. Each curriculum section becomes a **chapter** in the deck, containing multiple slides that tell the story progressively:

1. `section-title` — chapter name + goal intuition as subtitle + "Chapter N of M" label
2. `constraint` — the problem, made vivid (1-3 slides). Red accent.
3. `narrative` — essay-style prose expanding the constraint or design. Multiple paragraphs OK.
4. `analogy` — the memorable comparison that carries through. Blue accent.
5. `tradeoff` — what was optimized vs sacrificed (two-column: green/red)
6. `image` — embedded SVG or web image grounding the concept visually. Always AFTER explanation.
7. `insight` — the key intuition, stated powerfully. Gold accent. Screenshot-worthy.
8. `example` — real-world grounding with specific products, events, numbers. Blue accent.
9. `bigpicture` — where we are in the curriculum, what's covered/upcoming/skipped

Additional types as needed: `comparison` (side-by-side table), `definition` (key term defined through the constraint that created it, purple accent), `quote`, `summary` (end-of-chapter takeaways, fragments build one at a time), `content` (general-purpose bullets, fallback), `html` (custom HTML for complex visuals).

See `references/slide-schema.md` for the exact JSON format and fields for each type.

### Slide Content Rules

- **More text than a typical presentation** — this is for reading on a phone, not projecting in a room
- Each slide should be a self-contained idea that makes sense without the lecture
- Use the narrative, not just bullets — short paragraphs are fine
- Color-code: red/warm for constraints/problems, green/cool for solutions/designs, gold for insights
- Progressive reveal (fragments) for slides where ideas build
- For visual slides, embed SVG directly via the `html_content` field — comparison tables, concept progressions, simple diagrams

### How to Generate

Prepare the full slide data as JSON (see `references/slide-schema.md`) and pipe it to the generation script:

```bash
cat slide_data.json | python3 SKILL_DIR/scripts/generate_deck.py \
  --title "Topic Title" \
  --slug "topic-slug" \
  --repo-path <a folder you choose>
```

Then deploy:

```bash
python3 SKILL_DIR/scripts/deploy.py \
  --repo-path <a folder you choose> \
  --title "Topic Title" \
  --slug "topic-slug" \
  --sections N \
  --tags "tag1,tag2"
```

---

## NotebookLM Podcast Source

NotebookLM (https://notebooklm.google.com) turns source documents into conversational podcasts with AI hosts. The key is giving it a well-structured source the hosts can riff on.

### What Makes a Good NotebookLM Source

- **Tells a story** with a clear narrative arc, not bullet points
- **Has strong opinions** — "this is important because..." gives the hosts something to react to
- **Includes "aha moments"** explicitly — "here's the surprising part..." becomes a podcast highlight
- **Uses concrete examples** — the hosts pick these up and run with them
- **Has natural section breaks** — each becomes a podcast segment
- **Includes rhetorical questions** — these become discussion points
- **Names what's surprising or counterintuitive** — "most people think X, but actually Y"

### Source Structure

Generate a markdown document following the curriculum structure:

```markdown
# [Topic]: Why Things Had to Be This Way

## The Big Question
[Frame the central constraint in a compelling, story-like way]

## Chapter 1: [Section Title]
### The Constraint
[What problem existed — vivid, concrete, with historical context]

### The Inevitable Design (or The Lucky Accident)
[What was chosen and WHY — the causal chain that made it unavoidable, or the honest chance-discovery story plus why it was kept]

### The Surprising Part
[The non-obvious insight — this is podcast gold]

### Real-World Grounding
[Concrete examples, real products, real numbers]

### What This Means in Practice
[How practitioners think about this]

## Chapter 2: [Section Title]
[... same pattern ...]

## The Big Picture
[How everything connects — the "zoom out" moment]

## What We Deliberately Skipped (And Why)
[Brief mentions of adjacent domains — gives hosts bonus material to explore]

## The One Thing to Remember
[Single powerful takeaway]
```

### How to Generate and Use

1. Save the source document to: `<a folder you choose>/podcasts/<slug>-source.md`
2. Commit and push to the repo
3. Tell Natalia how to use NotebookLM: New Notebook → upload/paste the source → "Audio Overview" → "Generate" → ~2-3 minutes → listen in-browser or download.
