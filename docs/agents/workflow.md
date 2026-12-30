# Development workflow

Every change reaches `main` through a squash-merged PR. GitHub signs the squash commit, so `main` shows only **Verified** commits. This machine has no gpg: a local commit pushed straight to `main` is Unverified.

GitHub enforces this. A ruleset on `main` requires a PR and requires the `check`, `e2e` and `title` jobs to pass. It also blocks force pushes and branch deletion. The repo allows squash merges only, uses the PR title as the commit subject, and deletes the branch after merge. `.github/workflows/pr-title.yml` checks that the PR title is a Conventional Commit. The ruleset does not use "require signed commits": that rule also checks the unsigned commits on the PR branch and blocks the squash merge. PR-only, squash-only merging already makes every commit on `main` GitHub-signed.

## Steps

1. **Branch.** `git switch main && git pull`, then `git switch -c codex/<issue>-<slug>` (no issue: `codex/<slug>`). A visible UI change needs the owner's OK on a design preview first (`ui-preview.md`).
2. **Build.** Write tests with the code. Keep throwaway files (logs, one-off screenshots, trash) in `/tmp/novarium-tickets/`, which a reboot empties. Keep grilling records and design previews in the git-ignored `.scratch/`; they may name books, so never commit these files, and remove book titles from anything you copy into an issue, PR, ADR or the glossary (screenshots included). Done when the local checks for the size of the change pass; CI runs the full set on every PR:
   - Copy, order or style only: `pnpm typecheck`.
   - Logic: also `pnpm test` and the e2e tests of the touched area, `pnpm --filter @novarium/web e2e -g "<title or #issue>"`.
3. **Verify behaviour.** Done when the evidence for every acceptance criterion is in hand.
   - **E2E first.** Repeatable owner UI checks go in `apps/web/e2e/*.e2e.ts` (Playwright). Extend the existing spec when a change touches import or preview. `pnpm --filter @novarium/web e2e` builds the web app and starts its own server on port 8788 with a fresh data directory; CI splits it into four shards on PRs, and the `e2e` job passes only when all four do; `main` does not rerun it. All tests share one server and library, so every test creates the data it needs and passes when run alone.
   - **Local server.** `pnpm --filter @novarium/server dev:bg` builds the web app, replaces any running local server, listens on `0.0.0.0:8787`, and returns once `/api/health` is up. Logs go to `/tmp/novarium-tickets/wrangler.log`. Rerun it after a crash or a frontend change; stop it with `dev:stop`.
   - **Browser tool.** For one-off checks, keep one `cua_repl` session for the whole task: its first call and every reset print about 50 KB of documentation. Open one tab, reuse it with `cua.getTab`, and take a screenshot only when the evidence needs one.
   - **Book sources.** Use the local reader (see `book-source-debugging.md`).
4. **Commit.** Conventional Commits in English: `feat: …`, `fix(core): …`, `docs: …`. Body explains why; end with `Refs #N` when an issue applies. Push the branch.
5. **CI.** Pushing the branch and opening the PR (step 7) runs `.github/workflows/ci.yml` and `pr-title.yml` on a clean runner. Done when `gh pr checks <branch> --watch` reports `check`, `e2e` and `title` passed. `e2e` is listed only after its shards finish; run the command again if it is missing. If CI is unavailable, run install, typecheck, build, test and e2e in a fresh clone under `/tmp/novarium-tickets/<unique>`.
6. **Issue.** Tick every acceptance criterion the PR satisfies: read the body, turn `- [ ]` into `- [x]`, write it back with `gh issue edit <n> --body-file`. Leave unmet ones unticked and say why in an issue comment.
7. **PR.** Title is the Conventional Commit subject. Body uses the `pr` skill template (Summary, Evidence, Merge Danger) and ends with `Closes #N` when the issue is fully done, otherwise `Refs #N`.
8. **Review.** Dispatch a subagent with no parent history (`fork_turns: "none"`) to run the `code-review` skill against `main`. Give it the branch name and the issue number only; it reads the diff, the issue and `CODING_STANDARDS.md` itself. Tell it the checkout is shared and read-only for it: it reads code with `git diff main...<branch>` and `git show <branch>:<file>`, never switches branches and never adds a worktree. Post the findings and your answer to each (fixed, or why not) as one PR comment. After pushing fixes, wait for CI again; dispatch a new review only when a fix changes behaviour. Done when no finding is left without a fix or an answer.
9. **Merge.** Only with CI green: `gh pr merge <branch> --squash --delete-branch`, then `git switch main && git pull && git fetch --prune`. Editing the PR title or body reruns `title`, so finish edits before the last `gh pr checks --watch`.
10. **Deploy.** `pnpm deploy:cf` (deploys the Worker, then applies D1 migrations). Check production: `/api/health` and the changed endpoints or pages.
11. **Confirm.** `gh api 'repos/evan-hakuya/Novarium/commits?per_page=1' -q '.[0].commit.verification.verified'` prints `true`.

When every acceptance criterion is met, `scripts/finish-pr.sh <issue> <pr>` runs steps 6 and 9–11 in one go (waits until `check`, `e2e` and `title` pass, usually about two minutes, and stops on a failure; after re-running a failed shard, wait until `e2e` has restarted before running the script again; then merges, then ticks every `- [ ]` in the issue body, deploys, prints health and verified; with `NOVARIUM_SAMPLES` set it also runs the sample eval). Tick by hand when some criterion is unmet.

## Production data

Production is the owner's real library. Test data created there is removed by its own ID only; owner-created records stay untouched.

## Schema changes

Deploy runs `wrangler deploy` before `wrangler d1 migrations apply DB --remote`, so new code briefly serves requests on the old schema. Ship schema changes as expand, then contract: a PR may only add columns or tables, and the code must work while they are missing. Drop or rename in a later PR, after every deployment has applied the expand migration.

## Repairing history

When an Unverified or badly formatted commit lands on `main`: move it to a branch, rewrite it as one Conventional Commit, and reset `main` to the last good commit. The ruleset blocks the force push, so ask the owner first. Then disable the ruleset (get `<id>` from `gh api repos/evan-hakuya/Novarium/rulesets -q '.[].id'`, then `gh api -X PUT repos/evan-hakuya/Novarium/rulesets/<id> -f enforcement=disabled`), push with `--force-with-lease=main:<bad-sha>`, and set `enforcement=active` again right away. Continue from step 6.
