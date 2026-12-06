# Vendored Jev skill-suggestion policy

Source: https://github.com/davila7/claude-code-templates/tree/4efb68547887d2a4dd714074bd7ecb4171dc9fee/cli-tool/components/mods/productivity/jev-skill-suggestion

- Revision: `4efb68547887d2a4dd714074bd7ecb4171dc9fee`
- Original path: `hooks/policy.ts`
- License: MIT; original license reproduced in `LICENSE`.

`policy.ts` is an unchanged copy of the decision algorithm already vendored in skill-gateway. The hosted suggester in `src/jev.ts` uses its request builders, response readers, shortlist, gate, fit rejection, and final decision. Do not change thresholds or prompts inside the vendored file.
