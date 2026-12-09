# Design critique

How to run `/impeccable critique` on this repo. The skill's own `reference/critique.md` defines the method; this page holds what is specific to Novarium. `$D` below is the impeccable skill directory.

## Run a round

1. **Screenshots.** `SHOTS_DIR=/tmp/novarium-tickets/critique<N> pnpm --filter @novarium/web shots` runs `apps/web/e2e/shots/critique.shots.ts` against its own test server: wide light, wide dark and phone 390, each in edit, search results, one hit, stale panel, stale while editing and history. Extend that spec when a round needs another state; it is type-checked with the e2e code, so a renamed control breaks `pnpm typecheck`, not the next round.
2. **Server for B.** Assessment B checks the live page on 8787: start it with `dev:bg`, or `wrangler dev --ip 0.0.0.0 --port 8787` in a long-lived terminal so it outlives the session.
3. **Assessments.** Dispatch A and B in parallel as subagents with `fork_turns: "none"`, using the templates below. They are isolated from each other and from earlier snapshots.
4. **Report.** Merge both into the chat report the skill describes, starting with `Method: dual-agent (A: <name> · B: <name>)`, in Chinese. Add "since last time" against the previous snapshot in `apps/web/.impeccable/critique/` (local and git-ignored): fixed, partly fixed, still open or unchecked for each old finding.
5. **Snapshot.** `"$D/scripts/impeccable" critique-storage write <target file> <body.md> --meta <meta.json>`, then `critique-storage trend <target file> 5` for the trend line.

## Assessment A template

> Read-only design review of Novarium (`/Users/hakuya/Projects/Novarium`) for `/impeccable critique`, assessment A. Read `$D/reference/critique-rubric.md` and the Assessment A section of `$D/reference/critique.md`, then `PRODUCT.md`. Do not read earlier snapshots or run the detector. Target: `<files and states>`. Screenshots: `/tmp/novarium-tickets/critique<N>/` (rerun `pnpm --filter @novarium/web shots` with `SHOTS_DIR` set if a state is missing); look at them. Output in Chinese: findings F1… with P0–P3, location, problem and the suggested `/impeccable` command; Nielsen's 10 heuristics scored 0–4 with a total out of 40; design specificity; overall impression; strengths; persona red flags (first-time owner, long-form proofreader, phone owner, keyboard and screen-reader owner); minor issues; open questions. Never write a novel title. Leave the repo clean (`git status --short`).

## Assessment B template

> Read-only detector pass for `/impeccable critique`, assessment B, on Novarium (`/Users/hakuya/Projects/Novarium`). Read the Assessment B section of `$D/reference/critique.md`. Run `"$D/scripts/impeccable" detect --json` on `<files>`. Then run the in-page detector through `live-server` against `http://127.0.0.1:8787` at 1280 and 390 wide in `<states>`; keep your Playwright script in `/tmp/novarium-tickets/critique<N>/b-scratch/`. Log in with `OWNER_PASSWORD` from the repo's `.dev.vars` and never print it. Stop with `live-server stop --keep-inject`. Save screenshots and `b-report.json` to `/tmp/novarium-tickets/critique<N>/`. Output in Chinese: counts per state and viewport, each finding with rule, location and your verdict (real or false positive). Never write a novel title. Leave the repo clean.
