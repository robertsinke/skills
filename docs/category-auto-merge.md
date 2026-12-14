# Category-only catalog edits

For a same-repository PR by robertsinke on a `skills-ui/edit-skill-` branch, the category auto-merge workflow verifies that only existing catalog entries' categories changed. CI skips the test suite for these changes but still validates the catalog. SkillSpector finds no changed skill directories and its Report check still runs.

The workflow uses `pull_request_target` and checks out base-branch code. It installs only base dependencies, fetches the head commit as data, and verifies both parsed YAML and changed lines. It waits for successful `test` and `Report` checks before requesting a squash merge with the verified head SHA as a guard. A failed merge leaves a comment; it never updates the branch. Branch protection stays in place and needs no changes.

Merges made with `GITHUB_TOKEN` do not trigger normal push workflows on main. Railway deploys through its own GitHub integration. The postdeploy smoke workflow listens for successful `deployment_status` events or manual dispatch, not pushes; its automatic run depends on a deployment status event being emitted.
