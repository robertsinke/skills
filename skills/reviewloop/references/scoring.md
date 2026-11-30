# Score

`scripts/score-review.mjs` is the only scorer. Do not invent a different number in the pull request comment.

`Confidence: N/5` is the pull request grade. The loop exits only at `5/5` with zero unresolved reviewloop threads.

| Grade | When |
| --- | --- |
| 0 | The review JSON status is not `complete`. Stop the loop. This is not a code grade. |
| 1 | Two or more new P0 findings |
| 2 | One new P0 finding |
| 3 | No P0, at least one new P1 |
| 4 | No P0 or P1, at least one new P2 |
| 5 | No new P0, P1, or P2 |

New means `pre_existing` is not true. P3 findings stay in the summary and do not lower the grade. They are not inline threads, so they do not block the exit.

`Reviewer confidence: N/5` is how sure the review is. It maps the lowest ce-code-review confidence anchor on a new finding: 100 to 5, 75 to 4, 50 to 3, 25 to 2, 0 to 1. No new findings means 5. It does not decide the exit.
