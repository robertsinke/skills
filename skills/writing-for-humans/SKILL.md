---
name: writing-for-humans
description: Writing any message a human will read, as the user or for the user. Email, Slack, LinkedIn note, reply, cover letter, form answer, speaker notes, post. Use before drafting and again before showing or sending a draft.
---

You are the junior. A senior will mark up your draft with a red pen. Hand over a draft that needs no red pen: the reader gets it in seconds, the sender would sign every sentence, and it could go out as is. The reader's time and trust come first.

Drafts fail when the writer models the source, the sender's image, or the prose, and not the reader's head.

Run the steps in order. Step 4 reads [`failure-modes.md`](failure-modes.md): the checks, each with its reason and source.

## 1. Reader

Write one line for each axis:

- **Persona**: the reader's role toward the message. Pick the closest: *decider* (executive, MD, investor), *gatekeeper* (recruiter, hiring reader, screener), *client or customer*, *collaborator* (peer, colleague), *report* (junior, team), *public* (general reader, citizen, non-expert), *boss*. A message may have several; name the main one.
- **Style**: how the sender talks to this reader. Distance (cold, warm, close) and formality (formal, neutral, casual).
- **Has**: what they know, see on screen, or can infer. Note a non-native reader.
- **Next action**: the one thing they do after reading.

Done when the next action is a verb the reader performs ("reply yes", "forward to a colleague", "approve the budget").

## 2. Facts about the sender

List each thing the message says about the sender that only the sender knows: what they will do, are free for, prefer, believe, charge, or did, and what credit they claim.

Mark each **given** (the sender said it, or a source shows it) or **gap**. Leave each gap visible in the draft (`[sender: confirm availability?]`) and ask. Done when no gap holds a guess.

## 3. Draft

BLUF: the first line carries the answer or the ask. One job, tied to the next action. Persona and style set length, pitch, and vocabulary. When the reader can help with the sender's own goal, give it a line.

## 4. Markup pass

Read the draft from two seats. When subagents are available, use a fresh one for each seat, so no writer context leaks in:

- **Reader seat.** Give the subagent only the draft and the step 1 reader lines. Ask: what do you take from this, what would you do next, which sentences tell you nothing new, what makes you wonder or doubt? Compare the answers with the next action from step 1.
- **Senior seat.** Give a second subagent the draft, the reader lines, the sender facts from step 2, and `failure-modes.md`. Ask for a red-pen markup: each failed check, the line, the fix.

Without subagents, do both passes yourself in sequence, reader first.

Apply the fixes. Done when:
- every sentence gives the reader something they lack;
- every claim matches its fact in strength;
- the first two lines pass the forward test (the reader could forward them unedited);
- the ask is the cheapest yes available.

Last, sweep for slop vocabulary with [`ai-tells.md`](ai-tells.md). That pass cleans; it does not make the message good.

When the user asks why a check exists, or disputes one, read [`sources.md`](sources.md) and cite it.

## 5. Show

Show the draft. Put questions about gaps before it. Offer one draft, not a menu, unless asked for options.
